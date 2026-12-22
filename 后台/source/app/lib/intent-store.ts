import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db";
import {
  canvases,
  intentConversations,
  intentMessages,
  intentPlans,
  projects,
} from "../../db/schema";
import { mysqlNow } from "./mysql";

/**
 * 同一个任务（项目）下的画布共用一条对话。
 * 对话仍然落在某个具体 canvasId 上，但读写时按 projectId 查所有兄弟画布。
 */
export async function getProjectCanvasIds(canvasId: string) {
  const db = await getDb();
  const [canvas] = await db
    .select({ projectId: canvases.projectId })
    .from(canvases)
    .where(eq(canvases.id, canvasId))
    .limit(1);
  if (!canvas) return [canvasId];
  const siblings = await db
    .select({ id: canvases.id })
    .from(canvases)
    .where(eq(canvases.projectId, canvas.projectId));
  return siblings.length ? siblings.map((item) => item.id) : [canvasId];
}

async function taskTitleForCanvas(canvasId: string) {
  const db = await getDb();
  const [project] = await db
    .select({ name: projects.name })
    .from(canvases)
    .innerJoin(projects, eq(canvases.projectId, projects.id))
    .where(eq(canvases.id, canvasId))
    .limit(1);
  return project?.name?.trim() || "新的意图";
}

export async function getOrCreateConversation(input: {
  workspaceId: string;
  canvasId: string;
  userId: string;
  title?: string;
}) {
  const db = await getDb();
  const canvasIds = await getProjectCanvasIds(input.canvasId);
  const [existing] = await db
    .select()
    .from(intentConversations)
    .where(
      and(
        inArray(intentConversations.canvasId, canvasIds),
        eq(intentConversations.createdBy, input.userId),
        eq(intentConversations.status, "active"),
      ),
    )
    .orderBy(desc(intentConversations.updatedAt))
    .limit(1);
  if (existing) return existing;

  const defaultTitle = await taskTitleForCanvas(input.canvasId);
  const now = mysqlNow();
  const id = `conversation_${crypto.randomUUID()}`;
  await db.insert(intentConversations).values({
    id,
    workspaceId: input.workspaceId,
    canvasId: input.canvasId,
    createdBy: input.userId,
    title: input.title?.trim().slice(0, 180) || defaultTitle,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const [created] = await db
    .select()
    .from(intentConversations)
    .where(eq(intentConversations.id, id))
    .limit(1);
  if (!created) throw new Error("无法创建 Intent 会话");
  return created;
}

export async function readIntentState(conversationId: string) {
  const db = await getDb();
  const [messages, plans] = await Promise.all([
    db
      .select()
      .from(intentMessages)
      .where(eq(intentMessages.conversationId, conversationId))
      .orderBy(intentMessages.createdAt),
    db
      .select()
      .from(intentPlans)
      .where(eq(intentPlans.conversationId, conversationId))
      .orderBy(desc(intentPlans.version))
      .limit(1),
  ]);
  return {
    messages,
    plan: plans[0] ?? null,
  };
}
