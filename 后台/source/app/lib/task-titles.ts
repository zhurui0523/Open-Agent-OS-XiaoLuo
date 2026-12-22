import type { RowDataPacket } from "mysql2/promise";
import { mysqlExecute, mysqlRows } from "./mysql";

const DEFAULT_TASK_TITLES = new Set([
  "",
  "新的任务",
  "新的项目",
  "新的意图",
  "未命名画布",
  "灵境画布",
]);

const TASK_TITLE_RE = /^工作任务(\d+)$/;

interface ProjectTitleRow extends RowDataPacket {
  id: string;
  name: string;
}

function maxTaskNumber(names: string[]) {
  return names.reduce((max, name) => {
    const match = name.trim().match(TASK_TITLE_RE);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
}

/** 当前工作区下一个默认任务名：工作任务N */
export async function nextTaskTitle(workspaceId: string) {
  const rows = await mysqlRows<ProjectTitleRow>(
    `SELECT id, name
       FROM xiaoluo_v2_projects
      WHERE workspace_id = ?
        AND status IN ('active', 'archived')`,
    [workspaceId],
  );
  return `工作任务${maxTaskNumber(rows.map((row) => row.name)) + 1}`;
}

/**
 * 历史任务多数仍是“新的任务 / 新的意图 / 未命名画布”。
 * 首次进入工作区时按创建顺序补成 工作任务1、工作任务2…，
 * 自定义名称保持不动。
 */
export async function normalizeTaskTitles(workspaceId: string) {
  const projects = await mysqlRows<ProjectTitleRow>(
    `SELECT id, name
       FROM xiaoluo_v2_projects
      WHERE workspace_id = ?
        AND status IN ('active', 'archived')
      ORDER BY created_at ASC, id ASC`,
    [workspaceId],
  );
  let counter = maxTaskNumber(projects.map((project) => project.name));
  const updates: Array<{ projectId: string; title: string }> = [];
  for (const project of projects) {
    if (!DEFAULT_TASK_TITLES.has(project.name.trim())) continue;
    counter += 1;
    updates.push({ projectId: project.id, title: `工作任务${counter}` });
  }
  for (const item of updates) {
    await mysqlExecute(
      `UPDATE xiaoluo_v2_projects
          SET name = ?, updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ? AND status IN ('active', 'archived')`,
      [item.title, item.projectId],
    );
    await mysqlExecute(
      `UPDATE xiaoluo_v2_canvases
          SET title = ?, updated_at = CURRENT_TIMESTAMP(3)
        WHERE project_id = ?
          AND (title = '' OR title IN ('未命名画布', '灵境画布'))`,
      [item.title, item.projectId],
    );
    await mysqlExecute(
      `UPDATE xiaoluo_v2_intent_conversations
          SET title = ?, updated_at = CURRENT_TIMESTAMP(3)
        WHERE canvas_id IN (
          SELECT id FROM xiaoluo_v2_canvases WHERE project_id = ?
        )
          AND (title = '' OR title IN ('新的意图', '新的任务'))`,
      [item.title, item.projectId],
    );
  }
  return updates.length;
}
