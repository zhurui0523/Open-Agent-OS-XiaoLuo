import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { RowDataPacket } from "mysql2/promise";
import { getDb } from "../../../../db";
import { assets } from "../../../../db/schema";
import { jsonError, requireUser } from "../../../lib/auth";
import { requireWorkspaceAccess } from "../../../lib/authorization";
import { serializeFileAsset } from "../../../lib/asset-kernel";
import { purgeExpiredTrashedAssets } from "../../../lib/asset-trash-cleanup";
import {
  ASSET_TRASH_RETENTION_DAYS,
  ASSET_TRASH_RETENTION_HOURS,
} from "../../../lib/asset-trash-policy";
import {
  listTrashedPrograms,
  purgeExpiredTrashedPrograms,
} from "../../../lib/brain-programs";
import { mysqlRows } from "../../../lib/mysql";
import {
  purgeExpiredTrashedTasks,
  TASK_TRASH_RETENTION_DAYS,
} from "../../../lib/task-trash-cleanup";

interface TaskTrashRow extends RowDataPacket {
  id: string;
  name: string;
  description: string;
  deletedAt: string | null;
  updatedAt: string | null;
  canvasId: string | null;
  canvasTitle: string | null;
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = new URL(request.url).searchParams
      .get("workspaceId")
      ?.trim();
    if (!workspaceId) {
      return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    }
    await requireWorkspaceAccess(user.id, workspaceId, "view");

    await purgeExpiredTrashedTasks(workspaceId);
    await purgeExpiredTrashedPrograms(user.id);

    const db = await getDb();
    const cleanup = await purgeExpiredTrashedAssets({ db, workspaceId });
    const programs = await listTrashedPrograms(user.id);

    const tasks = await mysqlRows<TaskTrashRow>(
      `SELECT
         p.id,
         p.name,
         p.description,
         p.deleted_at AS deletedAt,
         p.updated_at AS updatedAt,
         (
           SELECT c.id FROM xiaoluo_v2_canvases c
           WHERE c.project_id = p.id
           ORDER BY c.created_at ASC
           LIMIT 1
         ) AS canvasId,
         (
           SELECT c.title FROM xiaoluo_v2_canvases c
           WHERE c.project_id = p.id
           ORDER BY c.created_at ASC
           LIMIT 1
         ) AS canvasTitle
       FROM xiaoluo_v2_projects p
       WHERE p.workspace_id = ?
         AND p.status = 'trashed'
       ORDER BY p.deleted_at DESC, p.updated_at DESC
       LIMIT 200`,
      [workspaceId],
    );

    const assetRows = await db
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, workspaceId),
          isNotNull(assets.trashedAt),
        ),
      )
      .orderBy(desc(assets.trashedAt))
      .limit(200);

    return Response.json({
      tasks,
      assets: assetRows.map(serializeFileAsset),
      programs,
      taskRetentionDays: TASK_TRASH_RETENTION_DAYS,
      assetRetentionDays: ASSET_TRASH_RETENTION_DAYS,
      assetRetentionHours: ASSET_TRASH_RETENTION_HOURS,
      purgedExpiredAssets: cleanup.deletedAssets,
    });
  } catch (error) {
    return jsonError(error, "读取回收站失败");
  }
}
