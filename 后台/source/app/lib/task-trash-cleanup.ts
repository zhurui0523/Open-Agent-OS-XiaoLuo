import { mysqlExecute } from "./mysql";

export const TASK_TRASH_RETENTION_DAYS = 30;

export async function purgeExpiredTrashedTasks(workspaceId: string) {
  try {
    const result = await mysqlExecute(
      `DELETE FROM xiaoluo_v2_projects
       WHERE workspace_id = ?
         AND status = 'trashed'
         AND deleted_at IS NOT NULL
         AND deleted_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${TASK_TRASH_RETENTION_DAYS} DAY)`,
      [workspaceId],
    );
    return result;
  } catch {
    // 自动清理失败不能阻断正常列表；下一轮加载时会再次尝试。
    return null;
  }
}
