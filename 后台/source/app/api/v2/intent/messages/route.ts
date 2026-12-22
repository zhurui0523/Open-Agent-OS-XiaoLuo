import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  intentConversations,
  intentMessages,
  intentPlans,
  assets,
  modelConnections,
  packageCapabilities,
  packages,
} from "../../../../../db/schema";
import { coreCapabilities } from "../../../../data";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import {
  getOrCreateConversation,
  readIntentState,
} from "../../../../lib/intent-store";
import { mysqlNow } from "../../../../lib/mysql";
import { packageAvailableToUser } from "../../../../lib/package-availability";
import { OFFICIAL_MODEL_WORKSPACE_ID } from "../../../../lib/official-models";
import {
  detectWishConflicts,
  diffWishPlans,
  diffWishPlanTasks,
  explicitlyStatedValue,
  shouldKeepPreviousPlan,
  shouldSkipHistoricalPreferences,
  type WishComparablePlan,
} from "../../../../lib/intent-analysis";
import {
  planIntent,
  type PlanRevisionContext,
} from "../../../../lib/server-intent-planner";
import { attachPlanRouting } from "../../../../lib/plan-routing";
import { buildAgentTeam } from "../../../../lib/dce";
import { recordWishPreferencesFromText } from "../../../../lib/wish-preferences";
import {
  buildClarificationProgress,
  nextWishClarificationState,
  parseWishClarificationState,
} from "../../../../lib/wish-clarification";
import type { IntentGap, WishConflict, WishRevisionChange } from "../../../../types";

const encoder = new TextEncoder();

function event(name: string, data: unknown) {
  return encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}


export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const canvasId = new URL(request.url).searchParams.get("canvasId")?.trim();
    if (!canvasId) {
      return Response.json({ error: "canvasId 必填" }, { status: 400 });
    }
    const access = await requireCanvasAccess(user.id, canvasId, "view");
    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId,
      userId: user.id,
    });
    return Response.json({
      conversation,
      ...(await readIntentState(conversation.id)),
    });
  } catch (error) {
    return jsonError(error, "读取 Intent 消息失败");
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      canvasId?: string;
      content?: string;
      metadata?: Record<string, unknown>;
      messageId?: string;
      role?: string;
    };
    const canvasId = payload.canvasId?.trim();
    const content = payload.content?.trim().slice(0, 20_000);
    if (!canvasId || !content) {
      return Response.json(
        { error: "canvasId 和 content 必填" },
        { status: 400 },
      );
    }
    const access = await requireCanvasAccess(user.id, canvasId, "edit");
    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId,
      userId: user.id,
    });
    const db = await getDb();
    const now = mysqlNow();
    const messageId = payload.messageId?.trim();
    if (messageId) {
      // 快照回写：按消息 id 更新 metadata（如结果资产地址），不插入重复行
      await db
        .update(intentMessages)
        .set({
          metadataJson: JSON.stringify(payload.metadata ?? {}).slice(0, 8_000),
        })
        .where(eq(intentMessages.id, messageId));
      return Response.json({ conversation, message: { id: messageId } });
    }
    const message = {
      id: `message_${crypto.randomUUID()}`,
      conversationId: conversation.id,
      // 用户消息也走 PATCH 落库（专业生成），role 由调用方指定（2026-09-28）
      role: (payload.role === "user" ? "user" : "assistant") as
        | "user"
        | "assistant",
      content,
      metadataJson: JSON.stringify(payload.metadata ?? {}).slice(0, 8_000),
      createdAt: now,
    };
    await db.insert(intentMessages).values(message);
    await db
      .update(intentConversations)
      .set({ updatedAt: now })
      .where(eq(intentConversations.id, conversation.id));
    return Response.json({ conversation, message });
  } catch (error) {
    return jsonError(error, "保存 Intent 消息失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      canvasId?: string;
      content?: string;
      attachments?: Array<{
        id?: string;
        uri?: string;
        name?: string;
        kind?: string;
        mimeType?: string;
      }>;
      preferredCapabilityId?: string;
      preferredModelId?: string;
    };
    const canvasId = payload.canvasId?.trim();
    const content = payload.content?.trim().slice(0, 20_000);
    if (!canvasId || !content) {
      return Response.json(
        { error: "canvasId 和 content 必填" },
        { status: 400 },
      );
    }
    const access = await requireCanvasAccess(user.id, canvasId, "edit");
    const requestedAttachments = (payload.attachments ?? [])
      .slice(0, 8)
      .filter((attachment) => Boolean(attachment.id));
    const attachmentIds = requestedAttachments.map((attachment) =>
      String(attachment.id),
    );
    const validAttachments = attachmentIds.length
      ? await (await getDb())
          .select({
            id: assets.id,
            uri: assets.uri,
            name: assets.name,
            kind: assets.kind,
            mimeType: assets.mimeType,
          })
          .from(assets)
          .where(
            and(
              eq(assets.workspaceId, access.workspaceId),
              inArray(assets.id, attachmentIds),
              isNull(assets.trashedAt),
            ),
          )
      : [];
    if (validAttachments.length !== attachmentIds.length) {
      return Response.json(
        { error: "附件不存在、已删除或当前账号无权访问" },
        { status: 400 },
      );
    }
    const preferredCapabilityId = payload.preferredCapabilityId?.trim();
    let preferredCapabilityTitle = "";
    if (preferredCapabilityId) {
      preferredCapabilityTitle =
        coreCapabilities.find(
          (capability) =>
            capability.id === preferredCapabilityId && capability.enabled,
        )?.title ?? "";
      if (!preferredCapabilityTitle) {
        const [packageCapability] = await (await getDb())
          .select({ title: packageCapabilities.title })
          .from(packageCapabilities)
          .innerJoin(packages, eq(packages.id, packageCapabilities.packageId))
          .where(
            and(
              eq(packageCapabilities.id, preferredCapabilityId),
              eq(packageCapabilities.enabled, true),
              packageAvailableToUser(access.workspaceId, user.id),
              eq(packages.enabled, true),
            ),
          )
          .limit(1);
        preferredCapabilityTitle = packageCapability?.title ?? "";
      }
      if (!preferredCapabilityTitle) {
        return Response.json(
          { error: "首选能力不存在、已禁用或当前账号无权访问" },
          { status: 400 },
        );
      }
    }
    const preferredModelId = payload.preferredModelId?.trim();
    let preferredModelName = "";
    if (preferredModelId) {
      const [preferredModel] = await (await getDb())
        .select({ name: modelConnections.name })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, preferredModelId),
            inArray(modelConnections.workspaceId, [
              access.workspaceId,
              OFFICIAL_MODEL_WORKSPACE_ID,
            ]),
            eq(modelConnections.enabled, true),
          ),
        )
        .limit(1);
      preferredModelName = preferredModel?.name ?? "";
      if (!preferredModelName) {
        return Response.json(
          { error: "首选模型不存在、已禁用或当前账号无权访问" },
          { status: 400 },
        );
      }
    }
    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId,
      userId: user.id,
      title: content.slice(0, 80),
    });
    const db = await getDb();
    // 会话工作记忆：取最近 6 条消息，供规划器解析「按刚才风格」「第二个方案」这类指代
    const recentMessageRows = await db
      .select({
        role: intentMessages.role,
        content: intentMessages.content,
        metadataJson: intentMessages.metadataJson,
      })
      .from(intentMessages)
      .where(eq(intentMessages.conversationId, conversation.id))
      .orderBy(desc(intentMessages.createdAt))
      .limit(6);
    const previousMessage = recentMessageRows[0];
    const sessionMemoryLines = [...recentMessageRows]
      .reverse()
      .map((row) => {
        const text = String(row.content ?? "").replace(/\s+/g, " ").trim().slice(0, 220);
        if (!text) return "";
        return `${row.role === "user" ? "用户" : "小逻"}：${text}`;
      })
      .filter(Boolean);
    let originalIntent = content;
    let answeringClarification = false;
    let followingRevision = false;
    let clarificationNote = "";
    let clarificationState: ReturnType<typeof parseWishClarificationState> = null;
    if (previousMessage?.role === "assistant") {
      const state = parseWishClarificationState(previousMessage.metadataJson);
      if (state) {
        clarificationState = state;
        const progress = buildClarificationProgress(state, content);
        originalIntent = progress.originalIntent;
        answeringClarification = true;
        followingRevision = state.fromRevision;
        clarificationNote = progress.clarificationNote;
      }
    }
    // 续聊修改：把同一会话最近一版计划压缩成上下文交给规划器，避免「改成 30 秒竖版」这类短句丢失上文
    let revisionContext: PlanRevisionContext | undefined;
    let previousSnapshot: WishComparablePlan | undefined;
    try {
      const [latestPlanRow] = answeringClarification && !followingRevision
        ? [undefined]
        : await db
        .select({ goal: intentPlans.goal, planJson: intentPlans.planJson })
        .from(intentPlans)
        .where(eq(intentPlans.conversationId, conversation.id))
        .orderBy(desc(intentPlans.version))
        .limit(1);
      if (latestPlanRow?.planJson) {
        const previousPlan = JSON.parse(latestPlanRow.planJson) as {
          goal?: unknown;
          deliverables?: unknown;
          constraints?: unknown;
          acceptance?: unknown;
          tasks?: unknown;
          slots?: unknown;
        };
        const stringList = (value: unknown) =>
          Array.isArray(value)
            ? value
                .map((item) =>
                  typeof item === "string"
                    ? item.trim()
                    : item && typeof item === "object"
                      ? String((item as { text?: unknown }).text ?? "").trim()
                      : "",
                )
                .filter(Boolean)
            : [];
        const previousDeliverables = stringList(previousPlan.deliverables);
        const previousConstraints = stringList(previousPlan.constraints);
        const previousAcceptance = stringList(previousPlan.acceptance);
        const previousGoal =
          (typeof previousPlan.goal === "string" && previousPlan.goal.trim()) ||
          latestPlanRow.goal ||
          "";
        revisionContext = {
          previousGoal,
          previousDeliverables,
          previousConstraints,
          previousTasks: Array.isArray(previousPlan.tasks)
            ? previousPlan.tasks
                .map((task) => {
                  if (!task || typeof task !== "object") return null;
                  const item = task as { title?: unknown; kind?: unknown };
                  const title = typeof item.title === "string" ? item.title.trim() : "";
                  if (!title) return null;
                  return {
                    title,
                    ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
                  };
                })
                .filter((task): task is { title: string; kind?: string } => Boolean(task))
            : [],
          previousAcceptance,
        };
        previousSnapshot = {
          goal: previousGoal,
          deliverables: previousDeliverables,
          constraints: previousConstraints,
          acceptance: previousAcceptance.map((text) => ({ text })),
          tasks: Array.isArray(previousPlan.tasks)
            ? previousPlan.tasks
                .map((task) => {
                  if (!task || typeof task !== "object") return null;
                  const item = task as { id?: unknown; title?: unknown; capability?: unknown };
                  const title = typeof item.title === "string" ? item.title.trim() : "";
                  if (!title) return null;
                  return {
                    title,
                    ...(typeof item.id === "string" ? { id: item.id } : {}),
                    ...(typeof item.capability === "string" ? { capability: item.capability } : {}),
                  };
                })
                .filter((task): task is { title: string; id?: string; capability?: string } => Boolean(task))
            : [],
          slots: Array.isArray(previousPlan.slots)
            ? (previousPlan.slots as NonNullable<WishComparablePlan["slots"]>)
            : undefined,
        };
      }
    } catch {
      // 计划读取失败不影响新规划
    }
    const now = mysqlNow();
    const userMessage = {
      id: `message_${crypto.randomUUID()}`,
      conversationId: conversation.id,
      role: "user" as const,
      content,
      metadataJson: JSON.stringify({
        attachments: validAttachments,
        ...(preferredCapabilityId
          ? { preferredCapabilityId, preferredCapabilityTitle }
          : {}),
        ...(preferredModelId ? { preferredModelId, preferredModelName } : {}),
      }),
      createdAt: now,
    };
    await db.insert(intentMessages).values(userMessage);
    await db
      .update(intentConversations)
      .set({ updatedAt: now })
      .where(eq(intentConversations.id, conversation.id));

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          try {
            controller.enqueue(
              event("message.accepted", {
                conversationId: conversation.id,
                message: userMessage,
              }),
            );
            controller.enqueue(
              event("planner.status", { status: "planning" }),
            );
            // 冲突确认时用户选择保留上一版计划：直接结束，不改计划也不调用模型
            const keepOriginalPlan =
              answeringClarification &&
              followingRevision &&
              shouldKeepPreviousPlan(content);
            if (keepOriginalPlan) {
              const keepMessage = {
                id: `message_${crypto.randomUUID()}`,
                conversationId: conversation.id,
                role: "assistant" as const,
                content: "好的，保留上一版计划，不做修改。",
                metadataJson: JSON.stringify({ interaction: "chat", keptPreviousPlan: true }),
                createdAt: mysqlNow(),
              };
              await db.insert(intentMessages).values(keepMessage);
              controller.enqueue(event("message.created", keepMessage));
              controller.enqueue(event("done", { ok: true, interaction: "chat" }));
              return;
            }
            // 用户明确说本次不继承历史偏好：本次规划不召回长期偏好（偏好本身保留，下次仍可继承）
            const skipHistoricalPreferences = shouldSkipHistoricalPreferences(content);
            const memoryBlock = sessionMemoryLines.length
              ? `【会话工作记忆（最近对话）】\n${sessionMemoryLines.join("\n")}`
              : "";
            const planningInputBase = [originalIntent, clarificationNote, memoryBlock]
              .filter(Boolean)
              .join("\n\n");
            const planningInput = validAttachments.length
              ? `${planningInputBase}\n\n参考附件：${validAttachments
                  .map((attachment) => `${attachment.name} (${attachment.uri})`)
                  .join("；")}`
              : planningInputBase;
            const preferenceInstructions = [
              preferredCapabilityTitle
                ? `用户明确指定首选能力：${preferredCapabilityTitle}。计划中优先使用该能力；只有模态确实不适配时才选择其他能力。`
                : "",
              preferredModelName
                ? `用户明确指定首选模型：${preferredModelName}。计划节点中优先使用该模型；只有模态确实不适配时才自动选择其他模型。`
                : "",
            ].filter(Boolean);
            const planned = await planIntent(
              access.workspaceId,
              preferenceInstructions.length
                ? `${planningInput}\n\n${preferenceInstructions.join("\n")}`
                : planningInput,
              revisionContext,
              skipHistoricalPreferences ? undefined : user.id,
              {
                previousSlots: followingRevision ? undefined : clarificationState?.knownSlots,
                latestUtterance: content,
                clarificationRounds: clarificationState?.rounds,
              },
            );
            // 长期偏好记忆：只抽取用户明确要求“以后/每次/默认/记住/禁用词”等可复用偏好
            await recordWishPreferencesFromText({
              workspaceId: access.workspaceId,
              userId: user.id,
              text: content,
            }).catch(() => []);
            // 愿望理解结果：可能只是聊天/讨论思路（不生成计划），也可能缺关键信息需要追问
            if (!planned.plan) {
              const askedQuestions = planned.clarification.filter(
                (gap) => gap.required,
              );
              const nextClarification = askedQuestions.length
                ? nextWishClarificationState(clarificationState, {
                    plannedClarification: planned.clarification,
                    plannedSlots: planned.slots,
                    originalIntent,
                    fromRevision: followingRevision,
                  })
                : null;
              const assistantMessage = {
                id: `message_${crypto.randomUUID()}`,
                conversationId: conversation.id,
                role: "assistant" as const,
                content:
                  planned.reply ||
                  "我还需要更多信息才能生成可执行计划。",
                metadataJson: JSON.stringify({
                  planner: planned.planner,
                  interaction: planned.interaction,
                  confidence: planned.confidence,
                  ...(askedQuestions.length && nextClarification
                    ? {
                        pendingGaps: planned.clarification,
                        originalIntent,
                        askedQuestions: nextClarification.askedQuestions,
                        fromRevision: nextClarification.fromRevision,
                        rounds: nextClarification.rounds,
                        knownSlots: nextClarification.knownSlots,
                      }
                    : {}),
                }),
                createdAt: mysqlNow(),
              };
              await db.insert(intentMessages).values(assistantMessage);
              controller.enqueue(event("message.created", assistantMessage));
              if (askedQuestions.length) {
                controller.enqueue(
                  event("planner.questions", {
                    gaps: planned.clarification,
                    status: "awaiting_input",
                    confidence: planned.confidence,
                  }),
                );
              }
              controller.enqueue(
                event("done", {
                  ok: true,
                  needsInput: askedQuestions.length > 0,
                  interaction: planned.interaction,
                }),
              );
              return;
            }
            const candidatePlan = planned.plan;
            // 续聊修改：计算与上一版计划的 diff 与互斥冲突；非用户明说的冲突先让用户选择
            let revisionConflicts: WishConflict[] = [];
            let revisionChanges: WishRevisionChange[] = [];
            let taskChanges: ReturnType<typeof diffWishPlanTasks> | undefined;
            if (revisionContext && previousSnapshot) {
              const nextSnapshot: WishComparablePlan = {
                goal: candidatePlan.goal,
                deliverables: candidatePlan.deliverables ?? [],
                constraints: candidatePlan.constraints ?? [],
                acceptance: candidatePlan.acceptance ?? [],
                tasks: candidatePlan.tasks.map((task) => ({ id: task.id, title: task.title, capability: task.capability })),
                slots: candidatePlan.slots,
              };
              revisionConflicts = detectWishConflicts(previousSnapshot, nextSnapshot);
              revisionChanges = diffWishPlans(previousSnapshot, nextSnapshot);
              taskChanges = diffWishPlanTasks(previousSnapshot, nextSnapshot);
              const acceptingRevisionDecision = answeringClarification && followingRevision;
              if (revisionConflicts.length && !acceptingRevisionDecision) {
                const unresolved = revisionConflicts.filter(
                  (conflict) =>
                    !explicitlyStatedValue(content, conflict.field, conflict.after),
                );
                if (unresolved.length) {
                  const conflictGaps: IntentGap[] = unresolved.map((conflict) => ({
                    id: `conflict_${conflict.field}`,
                    field: "constraints",
                    question: conflict.question,
                    required: true,
                  }));
                  const conflictOriginalIntent = [
                    `上一版计划目标：${revisionContext.previousGoal}`,
                    revisionContext.previousDeliverables.length
                      ? `上一版交付物：${revisionContext.previousDeliverables.join("；")}`
                      : "",
                    revisionContext.previousConstraints.length
                      ? `上一版约束：${revisionContext.previousConstraints.join("；")}`
                      : "",
                    `用户本轮修改：${content}`,
                  ]
                    .filter(Boolean)
                    .join("\n");
                  const replyText = [
                    "检测到与上一版计划有冲突，请确认后我再更新：",
                    ...unresolved.map((conflict, index) => `${index + 1}. ${conflict.question}`),
                  ].join("\n");
                  const conflictMessage = {
                    id: `message_${crypto.randomUUID()}`,
                    conversationId: conversation.id,
                    role: "assistant" as const,
                    content: replyText,
                    metadataJson: JSON.stringify({
                      planner: planned.planner,
                      interaction: "execute",
                      confidence: planned.confidence,
                      pendingGaps: conflictGaps,
                      originalIntent: conflictOriginalIntent,
                      askedQuestions: conflictGaps.map((gap) => gap.question),
                      fromRevision: true,
                      rounds: clarificationState ? clarificationState.rounds + 1 : 1,
                      knownSlots: previousSnapshot?.slots ?? [],
                    }),
                    createdAt: mysqlNow(),
                  };
                  await db.insert(intentMessages).values(conflictMessage);
                  controller.enqueue(event("message.created", conflictMessage));
                  controller.enqueue(
                    event("planner.questions", {
                      gaps: conflictGaps,
                      status: "awaiting_input",
                      confidence: planned.confidence,
                    }),
                  );
                  controller.enqueue(
                    event("done", {
                      ok: true,
                      needsInput: true,
                      interaction: "execute",
                    }),
                  );
                  return;
                }
              }
            }
            // 许愿式组队：愿望是“创建/组建一家公司、团队、工作室”时，
            // 先让 DCE 设计组织结构，缺的角色现场创建（Agent 入项目 / Skill 入工作区），再进入计划路由复用它们
            const teamWish =
              /(创建|组建|搭建|成立|打造|开一家|做一个).{0,16}(公司|团队|工作室|部门|小组|班子|组织)/.test(
                originalIntent,
              );
            let teamSummary: {
              company: string;
              workflow: string[];
              members: Array<{
                name: string;
                position: string;
                kind?: string;
                role?: string;
                origin?: string;
                responsibility?: string;
                packageId?: string;
                capabilityId?: string | null;
                authoring?: { mode: "llm" | "template"; modelId?: string };
                error?: string;
              }>;
              completionCriteria: string[];
              created: number;
              reused: number;
            } | null = null;
            let teamWarning = "";
            if (teamWish) {
              try {
                const team = (await buildAgentTeam({
                  workspaceId: access.workspaceId,
                  userId: user.id,
                  platformRole: user.platformRole,
                  task: originalIntent,
                  maxMembers: 5,
                })) as unknown as Record<string, unknown>;
                const rawMembers = Array.isArray(team.members)
                  ? (team.members as Array<Record<string, unknown>>)
                  : [];
                const rawWorkflow = Array.isArray(team.workflow)
                  ? team.workflow.filter((step): step is string => typeof step === "string" && !!step.trim())
                  : [];
                const rawCriteria = Array.isArray(team.completionCriteria)
                  ? team.completionCriteria.filter((item): item is string => typeof item === "string" && !!item.trim())
                  : [];
                teamSummary = {
                  company: typeof team.company === "string" ? team.company : "",
                  workflow: rawWorkflow,
                  members: rawMembers.map((member) => {
                    const rawAuthoring =
                      member.authoring && typeof member.authoring === "object"
                        ? (member.authoring as Record<string, unknown>)
                        : null;
                    return {
                      name: String(member.name ?? ""),
                      position:
                        typeof member.position === "string" && member.position
                          ? member.position
                          : String(member.name ?? ""),
                      kind: typeof member.kind === "string" ? member.kind : undefined,
                      role: typeof member.role === "string" ? member.role : undefined,
                      origin: typeof member.origin === "string" ? member.origin : undefined,
                      responsibility:
                        typeof member.responsibility === "string"
                          ? member.responsibility
                          : undefined,
                      packageId:
                        typeof member.packageId === "string" ? member.packageId : undefined,
                      capabilityId:
                        typeof member.capabilityId === "string" ? member.capabilityId : null,
                      ...(rawAuthoring
                        ? {
                            authoring: {
                              mode: rawAuthoring.mode === "llm" ? ("llm" as const) : ("template" as const),
                              ...(typeof rawAuthoring.modelId === "string"
                                ? { modelId: rawAuthoring.modelId }
                                : {}),
                            },
                          }
                        : {}),
                      ...(typeof member.error === "string" ? { error: member.error } : {}),
                    };
                  }),
                  completionCriteria: rawCriteria,
                  created: Number(team.created ?? 0) || 0,
                  reused: Number(team.reused ?? 0) || 0,
                };
              } catch (error) {
                teamWarning =
                  error instanceof Error ? error.message : "团队组建失败";
              }
            }
            const plan = await attachPlanRouting({
              plan: planned.plan,
              workspaceId: access.workspaceId,
              userId: user.id,
              platformRole: user.platformRole,
              teamMembers: teamSummary?.members ?? [],
            });
            const hasTaskChanges = Boolean(
              taskChanges &&
                (taskChanges.added.length || taskChanges.removed.length || taskChanges.changed.length),
            );
            if (
              revisionContext &&
              (revisionChanges.length || revisionConflicts.length || hasTaskChanges)
            ) {
              plan.revision = {
                changes: revisionChanges,
                conflicts: revisionConflicts,
                ...(hasTaskChanges ? { taskChanges } : {}),
              };
            }
            if (planned.preferenceNotes?.length) {
              plan.preferenceNotes = planned.preferenceNotes;
            }
            if (planned.experienceNotes?.length) {
              plan.experienceNotes = planned.experienceNotes;
            }
            const teamLine = teamSummary?.members.length
              ? `已为愿望组建团队「${teamSummary.company || "项目团队"}」：新造 ${teamSummary.created} 个角色、复用 ${teamSummary.reused} 个 —— ${teamSummary.members
                  .map(
                    (member) =>
                      `${member.position ?? member.name}${member.origin === "created" ? "（新建）" : member.origin === "reused" ? "（复用）" : ""}`,
                  )
                  .join("、")}。`
              : "";
            const assistantContent = plan.routing
              ? `计划已经生成：${plan.routing.matched} 个任务复用已有 Agent，${plan.routing.created} 个任务已自动补能力，${plan.routing.unmatched} 个任务待执行时再判定。确认后写入画布。`
              : "计划已经生成。你可以先检查和编辑节点，再确认写入画布。";
            const taskChangeLine = hasTaskChanges && taskChanges
              ? [
                  taskChanges.added.length ? `新增任务：${taskChanges.added.join("、")}` : "",
                  taskChanges.removed.length ? `移除任务：${taskChanges.removed.join("、")}` : "",
                  taskChanges.changed.length
                    ? `任务目标调整：${taskChanges.changed.map((item) => `${item.before} → ${item.after}`).join("；")}`
                    : "",
                ]
                  .filter(Boolean)
                  .join("；")
              : "";
            const revisionLine =
              revisionContext && revisionChanges.length
                ? `已按你的续聊修改更新计划（${revisionChanges.length} 处调整）。`
                : "";
            const subjectiveLine =
              plan.clarification?.length
                ? `还可以补充（不回答也会按当前计划推进）：${plan.clarification.map((gap) => gap.question).slice(0, 2).join(" ")}`
                : "";
            const correctionLine = plan.corrections?.length
              ? `已按你最新的改口更新（${plan.corrections.length} 处）：${plan.corrections
                  .map((item) => `${item.label} ${item.before} → ${item.after}`)
                  .join("；")}。`
              : "";
            const assistantMessage = {
              id: `message_${crypto.randomUUID()}`,
              conversationId: conversation.id,
              role: "assistant" as const,
              content: [correctionLine, revisionLine, taskChangeLine ? `任务变更：${taskChangeLine}。` : "", teamLine, assistantContent, subjectiveLine]
                .filter(Boolean)
                .join("\n"),
              metadataJson: JSON.stringify({
                planner: planned.planner,
                routing: plan.routing ?? null,
                ...(teamSummary ? { team: teamSummary } : {}),
                ...(teamWarning ? { teamWarning } : {}),
              }),
              createdAt: mysqlNow(),
            };
            await db.insert(intentMessages).values(assistantMessage);
            const [versionRow] = await db
              .select({
                nextVersion: sql<number>`COALESCE(MAX(${intentPlans.version}), 0) + 1`,
              })
              .from(intentPlans)
              .where(eq(intentPlans.conversationId, conversation.id));
            const version = Number(versionRow?.nextVersion ?? 1);
            const planRow = {
              id: `plan_${crypto.randomUUID()}`,
              conversationId: conversation.id,
              version,
              status: "awaiting_confirmation" as const,
              goal: plan.goal,
              planJson: JSON.stringify(plan),
              planner: planned.planner,
              createdAt: mysqlNow(),
              updatedAt: mysqlNow(),
            };
            await db.insert(intentPlans).values(planRow);
            controller.enqueue(event("message.created", assistantMessage));
            controller.enqueue(
              event("plan.ready", {
                id: planRow.id,
                version,
                planner: planned.planner,
                plan,
              }),
            );
            controller.enqueue(event("done", { ok: true }));
          } catch (error) {
            controller.enqueue(
              event("error", {
                error:
                  error instanceof Error ? error.message : "Planner 执行失败",
              }),
            );
          } finally {
            controller.close();
          }
        })();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  } catch (error) {
    return jsonError(error, "提交 Intent 失败");
  }
}
