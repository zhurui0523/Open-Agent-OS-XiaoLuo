/** 运行回滚：计算目标节点及其所有下游节点（依赖闭包），只重置这部分任务 */
export function computeRollbackNodeIds(
  tasks: Array<{ nodeId: string; dependenciesJson: string }>,
  targetNodeId: string,
): string[] {
  if (!tasks.some((task) => task.nodeId === targetNodeId)) return [];
  const children = new Map<string, string[]>();
  for (const task of tasks) {
    let deps: string[] = [];
    try {
      const parsed = JSON.parse(task.dependenciesJson || "[]");
      if (Array.isArray(parsed)) deps = parsed.map(String);
    } catch {
      deps = [];
    }
    for (const dep of deps) {
      const list = children.get(dep) ?? [];
      list.push(task.nodeId);
      children.set(dep, list);
    }
  }
  const closure = new Set<string>([targetNodeId]);
  const queue = [targetNodeId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of children.get(current) ?? []) {
      if (closure.has(child)) continue;
      closure.add(child);
      queue.push(child);
    }
  }
  return [...closure];
}