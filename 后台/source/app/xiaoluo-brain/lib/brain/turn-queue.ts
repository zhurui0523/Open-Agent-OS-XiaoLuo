/**
 * 回合队列的纯函数（8.4）：只负责顺序，不碰 UI/存储。
 * Codex 的 thread/queue 支持 reorder；这里先把它做成可测的一条交换逻辑。
 */
export function moveQueuedItem<T extends { id: number }>(
  items: T[],
  id: number,
  delta: -1 | 1,
): T[] {
  const index = items.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = items.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
