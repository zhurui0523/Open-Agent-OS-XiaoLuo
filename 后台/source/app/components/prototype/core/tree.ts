import type { ProtoNode } from "./types";

let seq = 0;
export function uid(prefix = "n"): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36).slice(-4)}${seq.toString(36)}`;
}

export function walk(root: ProtoNode, fn: (n: ProtoNode, parent: ProtoNode | null, depth: number) => void, parent: ProtoNode | null = null, depth = 0): void {
  fn(root, parent, depth);
  (root.children ?? []).forEach((c) => walk(c, fn, root, depth + 1));
}

export function findNode(root: ProtoNode, id: string): ProtoNode | null {
  if (root.id === id) return root;
  for (const c of root.children ?? []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

export function findParent(root: ProtoNode, id: string): ProtoNode | null {
  for (const c of root.children ?? []) {
    if (c.id === id) return root;
    const hit = findParent(c, id);
    if (hit) return hit;
  }
  return null;
}

/** 不可变更新：只克隆路径上的节点 */
export function updateNode(root: ProtoNode, id: string, updater: (n: ProtoNode) => ProtoNode): ProtoNode {
  if (root.id === id) return updater(root);
  if (!root.children) return root;
  let changed = false;
  const children = root.children.map((c) => {
    const next = updateNode(c, id, updater);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...root, children } : root;
}

export function removeNode(root: ProtoNode, id: string): ProtoNode {
  if (!root.children) return root;
  const filtered = root.children.filter((c) => c.id !== id);
  const children = filtered.map((c) => removeNode(c, id));
  return { ...root, children };
}

export function insertInside(root: ProtoNode, containerId: string, child: ProtoNode): ProtoNode {
  return updateNode(root, containerId, (n) => ({ ...n, children: [...(n.children ?? []), child] }));
}

export function insertAfter(root: ProtoNode, targetId: string, child: ProtoNode): ProtoNode {
  if (!root.children) return root;
  const idx = root.children.findIndex((c) => c.id === targetId);
  if (idx >= 0) {
    const children = [...root.children];
    children.splice(idx + 1, 0, child);
    return { ...root, children };
  }
  let changed = false;
  const children = root.children.map((c) => {
    const next = insertAfter(c, targetId, child);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...root, children } : root;
}

export function cloneWithNewIds(node: ProtoNode): ProtoNode {
  const copy: ProtoNode = {
    ...node,
    id: uid(node.type),
    props: { ...(node.props ?? {}) },
    style: { ...(node.style ?? {}) },
    layout: { ...(node.layout ?? {}) },
  };
  if (node.children) copy.children = node.children.map(cloneWithNewIds);
  return copy;
}

export function replaceNode(root: ProtoNode, id: string, next: ProtoNode): ProtoNode {
  if (root.id === id) return next;
  if (!root.children) return root;
  let changed = false;
  const children = root.children.map((c) => {
    const updated = replaceNode(c, id, next);
    if (updated !== c) changed = true;
    return updated;
  });
  return changed ? { ...root, children } : root;
}

export function isDescendant(ancestor: ProtoNode, id: string): boolean {
  for (const c of ancestor.children ?? []) {
    if (c.id === id || isDescendant(c, id)) return true;
  }
  return false;
}

/** 大纲跨容器移动：从原位置摘下，再插进目标容器（或插到原子组件后面） */
export function moveNode(root: ProtoNode, id: string, targetId: string, isContainerType: (type: string) => boolean): ProtoNode {
  if (id === targetId) return root;
  const node = findNode(root, id);
  if (!node) return root;
  if (isDescendant(node, targetId)) return root;
  const stripped = removeNode(root, id);
  const target = findNode(stripped, targetId);
  if (!target) return root;
  return isContainerType(target.type) ? insertInside(stripped, targetId, node) : insertAfter(stripped, targetId, node);
}

export function countNodes(root: ProtoNode): number {
  let n = 1;
  (root.children ?? []).forEach((c) => (n += countNodes(c)));
  return n;
}

export function siblingIndexOf(root: ProtoNode, id: string): number {
  const parent = findParent(root, id);
  if (!parent?.children) return -1;
  return parent.children.findIndex((c) => c.id === id);
}
