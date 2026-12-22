import type { Breakpoint, ProtoNode } from "./types";

/** 断点覆盖解析：返回合并后的节点（浅拷贝，不改原树） */
export function resolveNode(node: ProtoNode, bp: Breakpoint = "desktop"): ProtoNode {
  if (bp === "desktop" || !node.bp) return node;
  const ov = node.bp[bp];
  if (!ov) return node;
  return {
    ...node,
    style: { ...(node.style ?? {}), ...(ov.style ?? {}) },
    layout: { ...(node.layout ?? {}), ...(ov.layout ?? {}) },
    hidden: ov.hidden ?? node.hidden,
  };
}

export function hasOverride(node: ProtoNode, bp: Breakpoint): boolean {
  if (bp === "desktop") return false;
  const ov = node.bp?.[bp];
  return !!ov && ((ov.style && Object.keys(ov.style).length > 0) || (ov.layout && Object.keys(ov.layout).length > 0) || ov.hidden != null);
}
