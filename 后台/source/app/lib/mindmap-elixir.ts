/**
 * maps/*.md ↔ Mind Elixir 节点数据适配层。
 * Markdown 仍是唯一事实源；metadata 只记原始标题/列表类型，保证回写不把
 * 原有 `## 分支` 降级成项目符号。新节点默认按列表项序列化。
 */

import type { MindmapDocMeta, MindNode, MindNodeMeta } from "./mindmap";
import type { TagObj } from "mind-elixir";

export interface MindMeta {
  kind: "heading" | "item";
  level: number;
  synthetic?: boolean;
}

export interface ElixirNode {
  id: string;
  topic: string;
  children?: ElixirNode[];
  metadata?: MindMeta;
  expanded?: boolean;
  tags?: (string | TagObj)[];
  icons?: string[];
  note?: string;
  hyperLink?: string;
  image?: { url: string; width: number; height: number; fit?: "fill" | "contain" | "cover" };
  style?: NonNullable<MindNodeMeta["style"]>;
}

export interface ElixirData extends MindmapDocMeta {
  nodeData: ElixirNode;
}

function makeId(path: string): string {
  return "mm-" + path;
}

function toElixir(node: MindNode, path: string): ElixirNode {
  const meta = node.meta;
  return {
    id: makeId(path),
    topic: node.text,
    metadata: { kind: node.kind, level: node.level },
    children: node.children.map((child, index) => toElixir(child, `${path}-${index}`)),
    ...(meta?.tags?.length ? { tags: meta.tags } : {}),
    ...(meta?.icons?.length ? { icons: meta.icons } : {}),
    ...(meta?.note ? { note: meta.note } : {}),
    ...(meta?.hyperLink ? { hyperLink: meta.hyperLink } : {}),
    ...(meta?.image ? { image: meta.image } : {}),
    ...(meta?.style && Object.keys(meta.style).length ? { style: meta.style } : {}),
  };
}

/**
 * 森林 → 单根导图。Mind Elixir 只接受一棵树，多个顶层主题时补一个
 * “导图总览”根节点；真正保存时它会成为 md 里的 # 标题。
 */
export function toMindElixir(roots: MindNode[], docMeta?: MindmapDocMeta): ElixirData | null {
  if (!roots.length) return null;
  if (roots.length === 1) {
    return { ...docMeta, nodeData: toElixir(roots[0], "0") };
  }
  return {
    ...docMeta,
    nodeData: {
      id: makeId("root"),
      topic: "导图总览",
      metadata: { kind: "heading", level: 1, synthetic: true },
      children: roots.map((root, index) => toElixir(root, String(index))),
    },
  };
}

function toMind(node: ElixirNode, depth: number): MindNode {
  const meta = node.metadata;
  const kind = meta?.kind === "heading" || meta?.kind === "item" ? meta.kind : depth === 0 ? "heading" : "item";
  const level = meta?.level && meta.level >= 1 && meta.level <= 6
    ? meta.level
    : kind === "heading"
      ? Math.min(6, depth + 1)
      : depth + 1;
  const rich: MindNodeMeta = {};
  if (node.tags?.length) rich.tags = node.tags.map((tag) => (typeof tag === "string" ? tag : tag.text));
  if (node.icons?.length) rich.icons = node.icons;
  if (node.note) rich.note = node.note;
  if (node.hyperLink) rich.hyperLink = node.hyperLink;
  if (node.image) rich.image = node.image;
  if (node.style && Object.keys(node.style).length) rich.style = node.style;
  return {
    text: node.topic,
    kind,
    level,
    children: (node.children ?? []).map((child) => toMind(child, depth + 1)),
    ...(Object.keys(rich).length ? { meta: rich } : {}),
  };
}

/** Mind Elixir 节点树 → 森林（保留原始标题级数与列表层级） */
export function fromMindElixir(node: ElixirNode): MindNode[] {
  if (!node) return [];
  // 多根导图在加载时补了“导图总览”合成根；保存时要拆掉它，
  // 否则会把原文件写成一棵挂着多个 # 的假单根树。
  if (node.metadata?.synthetic && node.topic === "导图总览") {
    return (node.children ?? []).map((child) => toMind(child, 0));
  }
  return [toMind(node, 0)];
}

/** 保存时抽出摘要/箭头等文档级数据，避免它们只活在当前会话里。 */
export function extractMindmapDocMeta(data: ElixirData): MindmapDocMeta {
  return {
    ...(data.arrows?.length ? { arrows: data.arrows } : {}),
    ...(data.summaries?.length ? { summaries: data.summaries } : {}),
    ...(typeof data.direction === "number" ? { direction: data.direction } : {}),
  };
}
