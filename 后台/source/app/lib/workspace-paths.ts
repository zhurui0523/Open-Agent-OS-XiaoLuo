/**
 * 工作区路径单一事实源。
 * 沙箱服务与技能市场等模块共享同一套根目录与 owner 归一化规则，
 * 避免各模块各自推导路径导致落盘位置不一致。
 */
import path from "node:path";

export const WORKSPACE_ROOT = process.env.XIAOLUO_WORKSPACE_ROOT
  ? path.resolve(process.env.XIAOLUO_WORKSPACE_ROOT)
  : path.join(process.cwd(), ".data", "brain-workspace");

export function sanitizeOwner(userId: string): string {
  return userId.replace(/[^A-Za-z0-9._-]/g, "_") || "anonymous";
}

/** 用户的隔离持久工作区根目录（可能尚未创建） */
export function brainWorkspaceRoot(userId: string): string {
  return path.join(WORKSPACE_ROOT, sanitizeOwner(userId), "workspace");
}