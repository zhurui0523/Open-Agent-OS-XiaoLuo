/**
 * 小逻 v3 —— 结构化上下文压缩锚点（P1-7：学 DSH compaction / Codex compact）
 *
 * 目标：压缩后继续执行不丢「目标合同、验收标准、愿望单、关键文件、未完成项」。
 * 做法不依赖模型记性：
 *  1. 压缩前从旧消息与 todo 清单里抽取锚点；
 *  2. 摘要请求里显式要求保留这些锚点；
 *  3. 摘要返回后再用 applyCompactionAnchors 补齐模型漏掉的锚点原文。
 *
 * 本文件只做纯函数，方便单测；ChatAgent 在 compactHistoryIfNeeded 里调用。
 */
import type { ChatMessage } from "./types";

export interface CompactionAnchors {
  goal?: string;
  acceptanceCriteria: string[];
  wishes: string[];
  criticalFiles: string[];
  pendingItems: string[];
}

export interface CompactionTodoLike {
  content: string;
  status: string;
}

const MAX_LIST_ITEMS = 8;
const MAX_LINE_CHARS = 180;

function pushUnique(list: string[], value: string, limit = MAX_LIST_ITEMS): void {
  const clean = value.replace(/\s+/g, " ").trim().slice(0, MAX_LINE_CHARS);
  if (!clean) return;
  if (list.some((item) => item === clean || item.includes(clean) || clean.includes(item))) return;
  if (list.length >= limit) return;
  list.push(clean);
}

function contentOf(message: ChatMessage): string {
  return typeof message.content === "string" ? message.content : "";
}

/** 从旧消息与 todo 清单中抽取压缩必须保留的锚点 */
export function extractCompactionAnchors(
  messages: ChatMessage[],
  todos?: CompactionTodoLike[] | null,
): CompactionAnchors {
  const anchors: CompactionAnchors = {
    acceptanceCriteria: [],
    wishes: [],
    criticalFiles: [],
    pendingItems: [],
  };
  const fileRe =
    /(?:[A-Za-z]:\\|\/)?[A-Za-z0-9_\u4e00-\u9fa5.-]+(?:[\\/][A-Za-z0-9_\u4e00-\u9fa5.-]+)+\.(?:tsx?|jsx?|mjs|cjs|py|md|json|css|html|vue|go|rs|java|ya?ml|toml|sql)/g;

  for (const message of messages) {
    const text = contentOf(message);
    if (!text) continue;
    if (!anchors.goal && message.role === "system") {
      const goalMatch = /\[当前目标\]\s*([^\n]{1,500})/.exec(text);
      if (goalMatch) anchors.goal = goalMatch[1].replace(/\s+/g, " ").trim().slice(0, 400);
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const accept = /(?:验收标准|验收条件|完成标准|完成条件|acceptance\s+criteria)\s*[:：]?\s*(.+)/i.exec(line);
      if (accept) pushUnique(anchors.acceptanceCriteria, accept[1]);
      const wish = /(?:愿望单|需求合同|用户愿望|用户诉求|wishlist|合同要求)\s*[:：]?\s*(.+)/i.exec(line);
      if (wish) pushUnique(anchors.wishes, wish[1]);
      const pending = /^(?:[-*]\s*)?(?:\[\s*\]|待办|未完成|TODO)\s*[:：]?\s*(.+)$/i.exec(line);
      if (pending) pushUnique(anchors.pendingItems, pending[1]);
      if (line.startsWith("【子 Agent 改过的文件】") || line.startsWith("关键文件") || line.startsWith("改动文件")) {
        for (const match of line.matchAll(fileRe)) pushUnique(anchors.criticalFiles, match[0]);
      }
    }
    for (const match of text.matchAll(fileRe)) {
      // 只把消息里明确出现过的路径作为关键文件候选；上限 8 条，避免把整段日志路径全收进来
      if (anchors.criticalFiles.length >= MAX_LIST_ITEMS) break;
      pushUnique(anchors.criticalFiles, match[0]);
    }
  }

  for (const todo of todos ?? []) {
    if (todo.status === "complete") continue;
    pushUnique(anchors.pendingItems, todo.content);
  }
  return anchors;
}

/** 把锚点拼成一段给模型/摘要的固定文本（空锚点返回空串） */
export function formatCompactionAnchors(anchors: CompactionAnchors): string {
  const lines: string[] = [];
  if (anchors.goal) lines.push(`- 当前目标：${anchors.goal}`);
  if (anchors.wishes.length) lines.push(`- 愿望/需求合同：${anchors.wishes.join("；")}`);
  if (anchors.acceptanceCriteria.length) lines.push(`- 验收标准：${anchors.acceptanceCriteria.join("；")}`);
  if (anchors.criticalFiles.length) lines.push(`- 关键文件：${anchors.criticalFiles.join("、")}`);
  if (anchors.pendingItems.length) lines.push(`- 未完成项：${anchors.pendingItems.join("；")}`);
  return lines.join("\n");
}

export const COMPACTION_PROMPT_ADDON =
  "\n\n【压缩硬要求】摘要必须逐项保留：当前目标、愿望单/需求合同、验收标准、关键文件路径、未完成项；宁可直接照抄关键句，也不要概括掉。";

/** 摘要之后补齐模型漏掉的锚点，保证压缩前后验收口径不丢 */
export function applyCompactionAnchors(digest: string, anchors: CompactionAnchors, maxChars = 1400): string {
  const base = digest.trim();
  const block = formatCompactionAnchors(anchors);
  if (!block) return base.slice(0, maxChars);
  const missingLines = block
    .split("\n")
    .filter(Boolean)
    .filter((line) => {
      const values = line.replace(/^-\s*[^：]+：/, "").split(/[；、]/).map((s) => s.trim()).filter(Boolean);
      return values.some((value) => value.length >= 4 && !base.includes(value));
    });
  if (missingLines.length === 0) return base.slice(0, maxChars);
  const merged = `${base}${base ? "\n" : ""}【压缩锚点·必须保留】\n${missingLines.join("\n")}`;
  return merged.slice(0, maxChars);
}

/** 从压缩后的消息列表里找出摘要正文（供事件日志/审计读取） */
export function detectCompactionSummary(messages: unknown[]): string {
  for (const item of messages) {
    if (!item || typeof item !== "object") continue;
    const message = item as { role?: unknown; content?: unknown };
    if (message.role !== "system" || typeof message.content !== "string") continue;
    if (message.content.startsWith("[早前对话摘要]")) {
      return message.content.replace(/^\[早前对话摘要\]\s*/, "").slice(0, 2000);
    }
  }
  return "";
}