/**
 * 协作板持久化存储（.data/brain-collab/{userId}/{conversationId}.json）
 *
 * 与长期记忆相同的数据落盘纪律：owner/conversation 只留文件名安全字符，
 * 前导点换掉；写入走临时文件 + 原子 rename；坏档/缺档按无档处理，不阻塞对话启动。
 */

import path from "node:path";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { AgentGraphSnapshot } from "../xiaoluo-brain/lib/brain/agent-organization";

const COLLAB_DATA_DIR = path.join(process.cwd(), ".data", "brain-collab");

function safePathPart(value: string): string {
  return (
    String(value ?? "")
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/^\.+/, "_") || "_"
  );
}

type BoardListener = (snapshot: AgentGraphSnapshot) => void;
const boardListeners = new Map<string, Set<BoardListener>>();
const boardLatest = new Map<string, AgentGraphSnapshot>();

function boardKey(userId: string, conversationId: string): string {
  return safePathPart(userId) + "::" + safePathPart(conversationId);
}

/** 实时订阅协作板快照（同一进程内 SSE/WebSocket 推送用）；返回取消订阅函数 */
export function subscribeCollabBoard(
  userId: string,
  conversationId: string,
  listener: BoardListener,
): () => void {
  const key = boardKey(userId, conversationId);
  let set = boardListeners.get(key);
  if (!set) {
    set = new Set();
    boardListeners.set(key, set);
  }
  set.add(listener);
  const latest = boardLatest.get(key);
  if (latest) {
    try {
      listener(latest);
    } catch {
      // 单个订阅者异常不影响其他订阅者
    }
  }
  return () => {
    const current = boardListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (!current.size) boardListeners.delete(key);
  };
}

export function getLatestCollabBoard(userId: string, conversationId: string): AgentGraphSnapshot | null {
  return boardLatest.get(boardKey(userId, conversationId)) ?? null;
}

function publishCollabBoard(userId: string, conversationId: string, snapshot: AgentGraphSnapshot): void {
  const key = boardKey(userId, conversationId);
  boardLatest.set(key, snapshot);
  const set = boardListeners.get(key);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener(snapshot);
    } catch {
      // 推送失败不影响落盘与其他订阅者
    }
  }
}

export class FileCollabStore {
  private readonly file: string;

  private readonly userId: string;
  private readonly conversationId: string;

  constructor(userId: string, conversationId: string) {
    this.userId = userId;
    this.conversationId = conversationId;
    this.file = path.join(
      COLLAB_DATA_DIR,
      safePathPart(userId),
      safePathPart(conversationId) + ".json",
    );
  }

  load(): AgentGraphSnapshot | null {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<AgentGraphSnapshot>;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !parsed.root ||
        !Array.isArray(parsed.nodes) ||
        !Array.isArray(parsed.identities) ||
        !Array.isArray(parsed.edges) ||
        !Array.isArray(parsed.messages)
      ) {
        return null;
      }
      return parsed as AgentGraphSnapshot;
    } catch {
      return null;
    }
  }

  save(snapshot: AgentGraphSnapshot): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot), "utf8");
    renameSync(tmp, this.file);
    publishCollabBoard(this.userId, this.conversationId, snapshot);
  }
}