import type { Master, ProtoDoc, ProtoNode } from "./types";
import { cloneWithNewIds, findNode, replaceNode, uid } from "./tree";

/**
 * 母版 / 实例
 *
 * - 母版 = 一份被存起来的子树，挂在 doc.masters 上，跟着文档一起存档
 * - 实例 = 节点树里的一个「指针」，只存 masterId，不存内容；渲染时展开母版
 * - 改母版 → 所有实例一起变；实例不能单独改内部，要改就「解除」成独立副本
 *
 * 这样做而不是引用同一批节点 id，是因为实例必须能在不同页面重复出现，
 * 而 id 在同一文档里必须唯一——指针模型天然避开 id 冲突。
 */

export const listMasters = (doc: ProtoDoc): Master[] => doc.masters ?? [];

export function findMaster(doc: ProtoDoc, id: string | undefined): Master | undefined {
  if (!id) return undefined;
  return (doc.masters ?? []).find((m) => m.id === id);
}

/** 把当前选中的子树存成母版；返回新文档与新母版 */
export function addMaster(doc: ProtoDoc, node: ProtoNode, name: string): { doc: ProtoDoc; master: Master } {
  const master: Master = { id: uid("m"), name, root: cloneWithNewIds(node) };
  return { doc: { ...doc, masters: [...(doc.masters ?? []), master] }, master };
}

/** 生成一个实例节点：只记 masterId，宽度沿用母版根节点的宽度策略（默认自适应） */
export function instanceFrom(master: Master): ProtoNode {
  const w = master.root.style;
  return {
    id: uid("inst"),
    type: "instance",
    name: master.name,
    props: { masterId: master.id, masterName: master.name },
    style: {
      widthMode: w?.widthMode ?? "hug",
      ...(w?.widthMode === "fixed" && w.width ? { width: w.width } : {}),
      ...(w?.widthMode === "fill" ? { widthMode: "fill" as const } : {}),
      heightMode: "hug",
    },
    layout: { mode: "stack", direction: "column" },
  };
}

export function updateMasterRoot(doc: ProtoDoc, masterId: string, node: ProtoNode): ProtoDoc {
  return {
    ...doc,
    masters: (doc.masters ?? []).map((m) => (m.id === masterId ? { ...m, root: cloneWithNewIds(node) } : m)),
  };
}

export function renameMaster(doc: ProtoDoc, masterId: string, name: string): ProtoDoc {
  return {
    ...doc,
    masters: (doc.masters ?? []).map((m) => (m.id === masterId ? { ...m, name } : m)),
  };
}

export function removeMaster(doc: ProtoDoc, masterId: string): ProtoDoc {
  return { ...doc, masters: (doc.masters ?? []).filter((m) => m.id !== masterId) };
}

/** 解除实例：把母版内容深拷贝成普通节点，之后可以随意改，不再联动 */
export function detachInstance(doc: ProtoDoc, instanceId: string): ProtoDoc {
  const master = (() => {
    for (const p of doc.pages) {
      const node = findNode(p.root, instanceId);
      if (node) return findMaster(doc, node.props.masterId);
    }
    return undefined;
  })();
  if (!master) return doc;
  return {
    ...doc,
    pages: doc.pages.map((p) => {
      const node = findNode(p.root, instanceId);
      if (!node) return p;
      const copy = cloneWithNewIds(master.root);
      copy.name = node.name ?? copy.name;
      return { ...p, root: replaceNode(p.root, instanceId, copy) };
    }),
  };
}

/** 统计某母版被用了多少次（含当前页与其它页） */
export function countInstances(doc: ProtoDoc, masterId: string): number {
  let n = 0;
  const scan = (node: ProtoNode) => {
    if (node.type === "instance" && node.props.masterId === masterId) n += 1;
    (node.children ?? []).forEach(scan);
  };
  doc.pages.forEach((p) => scan(p.root));
  return n;
}
