import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  canvases,
  intentConversations,
  intentMessages,
  intentPlans,
  projects,
} from "../../../../../db/schema";
import { jsonError, requireUser } from "../../../../lib/auth";
import { requireCanvasAccess } from "../../../../lib/authorization";
import {
  getOrCreateConversation,
  getProjectCanvasIds,
  readIntentState,
} from "../../../../lib/intent-store";
import { mysqlNow } from "../../../../lib/mysql";
import { normalizeTaskTitles } from "../../../../lib/task-titles";
import { purgeExpiredTrashedTasks } from "../../../../lib/task-trash-cleanup";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const canvasId = url.searchParams.get("canvasId")?.trim();
    const list = url.searchParams.get("list") === "true";
    if (!canvasId) {
      return Response.json({ error: "canvasId 必填" }, { status: 400 });
    }
    const access = await requireCanvasAccess(user.id, canvasId, "view");

    if (list) {
      // “最近”是工作区级任务列表：每个任务取当前活跃对话，
      // 同时带回项目与画布，切换条目时整个工作区一起切过去。
      await purgeExpiredTrashedTasks(access.workspaceId);
      await normalizeTaskTitles(access.workspaceId);
      const db = await getDb();
      const rows = await db
        .select({
          id: intentConversations.id,
          title: intentConversations.title,
          status: intentConversations.status,
          createdAt: intentConversations.createdAt,
          updatedAt: intentConversations.updatedAt,
          canvasId: intentConversations.canvasId,
          canvasTitle: canvases.title,
          projectId: canvases.projectId,
          projectName: projects.name,
          projectUpdatedAt: projects.updatedAt,
        })
        .from(intentConversations)
        .innerJoin(canvases, eq(canvases.id, intentConversations.canvasId))
        .innerJoin(projects, eq(projects.id, canvases.projectId))
        .where(
          and(
            eq(intentConversations.workspaceId, access.workspaceId),
            eq(intentConversations.createdBy, user.id),
            eq(intentConversations.status, "active"),
            eq(projects.status, "active"),
          ),
        )
        .orderBy(desc(intentConversations.updatedAt));
      // 历史数据中同一任务可能残留多条 active 对话，只保留最新一条
      const seenProjects = new Set<string>();
      const conversations = rows.filter((row) => {
        if (seenProjects.has(row.projectId)) return false;
        seenProjects.add(row.projectId);
        return true;
      });
      return Response.json({ conversations });
    }

    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId,
      userId: user.id,
    });
    const state = await readIntentState(conversation.id);
    return Response.json({ conversation, ...state });
  } catch (error) {
    return jsonError(error, "读取 Intent 会话失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      canvasId?: string;
      title?: string;
    };
    if (!payload.canvasId) {
      return Response.json({ error: "canvasId 必填" }, { status: 400 });
    }
    const access = await requireCanvasAccess(user.id, payload.canvasId, "edit");
    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId: payload.canvasId,
      userId: user.id,
      title: payload.title,
    });
    return Response.json({ conversation }, { status: 201 });
  } catch (error) {
    return jsonError(error, "创建 Intent 会话失败");
  }
}


export async function PATCH(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      canvasId?: string;
      conversationId?: string;
      action?: "clear" | "archive" | "restore" | "rename";
      title?: string;
    };
    const canvasId = payload.canvasId?.trim();
    const conversationId = payload.conversationId?.trim();
    const action = payload.action;
    if (!canvasId || !conversationId || !action) {
      return Response.json(
        { error: "canvasId、conversationId 和 action 必填" },
        { status: 400 },
      );
    }
    const access = await requireCanvasAccess(user.id, canvasId, "edit");
    const db = await getDb();
    // 任务内所有画布共享同一份对话：对话可以挂在兄弟画布上
    const canvasIds = await getProjectCanvasIds(canvasId);
    const [ownedConversation] = await db
      .select({ id: intentConversations.id, title: intentConversations.title })
      .from(intentConversations)
      .where(
        and(
          eq(intentConversations.id, conversationId),
          inArray(intentConversations.canvasId, canvasIds),
          eq(intentConversations.createdBy, user.id),
        ),
      )
      .limit(1);
    if (!ownedConversation) {
      return Response.json({ error: "对话不存在或无权操作" }, { status: 404 });
    }

    if (action === "clear") {
      // 清空当前对话的所有消息和计划
      await db
        .delete(intentMessages)
        .where(eq(intentMessages.conversationId, conversationId));
      await db
        .delete(intentPlans)
        .where(eq(intentPlans.conversationId, conversationId));
      return Response.json({ ok: true });
    }

    if (action === "archive") {
      // 结束当前对话（archived），自动从首条用户消息提取标题
      const now = mysqlNow();
      const firstMessage = await db.query.intentMessages.findFirst({
        where: eq(intentMessages.conversationId, conversationId),
        orderBy: (messages, { asc }) => [asc(messages.createdAt)],
      });
      let title = ownedConversation.title?.trim() || "";
      if (!title || title === "新的意图" || title === "新的任务") {
        title = "对话 " + new Date().toLocaleDateString("zh-CN");
        if (firstMessage?.content) {
          // 仅对默认标题的旧对话，用首条用户消息补一个可读标题
          title = firstMessage.content.slice(0, 30).replace(/\n/g, " ").trim();
        }
      }
      // 新任务开始时，同项目内只允许存在这一条即将归档的 active 对话，
      // 其他历史遗留 active 一并归档，避免“新建任务”被旧对话顶替。
      await db
        .update(intentConversations)
        .set({ status: "archived", updatedAt: now })
        .where(
          and(
            inArray(intentConversations.canvasId, canvasIds),
            eq(intentConversations.createdBy, user.id),
            eq(intentConversations.status, "active"),
            ne(intentConversations.id, conversationId),
          ),
        );
      await db
        .update(intentConversations)
        .set({ status: "archived", title, updatedAt: now })
        .where(
          and(
            eq(intentConversations.id, conversationId),
            eq(intentConversations.status, "active"),
          ),
        );
      const newConversation = await getOrCreateConversation({
        workspaceId: access.workspaceId,
        canvasId,
        userId: user.id,
      });
      return Response.json({ conversation: newConversation });
    }

    if (action === "restore") {
      // 同一任务只保留一条 active 对话，恢复目标时先归档同项目的其他 active
      const now = mysqlNow();
      await db
        .update(intentConversations)
        .set({ status: "archived", updatedAt: now })
        .where(
          and(
            inArray(intentConversations.canvasId, canvasIds),
            eq(intentConversations.createdBy, user.id),
            eq(intentConversations.status, "active"),
            ne(intentConversations.id, conversationId),
          ),
        );
      await db
        .update(intentConversations)
        .set({ status: "active", updatedAt: now })
        .where(
          and(
            eq(intentConversations.id, conversationId),
            eq(intentConversations.status, "archived"),
          ),
        );
      const state = await readIntentState(conversationId);
      return Response.json({ conversation: { id: conversationId }, ...state });
    }

    if (action === "rename") {
      const newTitle = (payload as { title?: string }).title?.trim();
      if (!newTitle) {
        return Response.json({ error: "title 必填" }, { status: 400 });
      }
      const now = mysqlNow();
      await db
        .update(intentConversations)
        .set({ title: newTitle, updatedAt: now })
        .where(eq(intentConversations.id, conversationId));
      return Response.json({ ok: true });
    }

    return Response.json({ error: "未知 action" }, { status: 400 });
  } catch (error) {
    return jsonError(error, "操作 Intent 会话失败");
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      canvasId?: string;
      conversationId?: string;
    };
    const canvasId = payload.canvasId?.trim();
    const conversationId = payload.conversationId?.trim();
    if (!canvasId || !conversationId) {
      return Response.json(
        { error: "canvasId 和 conversationId 必填" },
        { status: 400 },
      );
    }

    const access = await requireCanvasAccess(user.id, canvasId, "edit");
    const db = await getDb();
    const canvasIds = await getProjectCanvasIds(canvasId);
    const conversationFilter = and(
      eq(intentConversations.id, conversationId),
      inArray(intentConversations.canvasId, canvasIds),
      eq(intentConversations.createdBy, user.id),
    );
    const [conversationToDelete] = await db
      .select({ id: intentConversations.id })
      .from(intentConversations)
      .where(conversationFilter)
      .limit(1);

    if (!conversationToDelete) {
      return Response.json({ error: "对话不存在或无权删除" }, { status: 404 });
    }

    await db.delete(intentConversations).where(conversationFilter);
    const conversation = await getOrCreateConversation({
      workspaceId: access.workspaceId,
      canvasId,
      userId: user.id,
    });

    return Response.json({
      ok: true,
      deletedConversationId: conversationId,
      conversation,
    });
  } catch (error) {
    return jsonError(error, "删除 Intent 对话失败");
  }
}
