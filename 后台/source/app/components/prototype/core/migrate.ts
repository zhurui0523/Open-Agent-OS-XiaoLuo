import type { LegacyDoc, LegacyBlock, ProtoDoc, ProtoNode, ProtoPage, NodeStyle, LayoutSpec } from "./types";
import { uid } from "./tree";
import { THEMES, DEFAULT_THEME } from "./tokens";

/**
 * 旧原型迁移：prototypes/<slug>/prototype.json（version 2，扁平 blocks）
 * → 新 Scene Graph（version 3，容器树）。
 * 目标：已有原型不丢内容、不崩，打开即升级。
 */

function mapHeading(block: LegacyBlock): ProtoNode {
  const level = (block.props?.level as "h1" | "h2" | "h3") || "h1";
  const size = level === "h1" ? 32 : level === "h2" ? 24 : 18;
  return {
    id: block.id || uid("text"),
    type: "text",
    props: { text: block.props?.text ?? "标题" },
    style: { fontSize: block.props?.size ?? size, fontWeight: block.props?.weight ?? 700, color: block.props?.color ?? "text", lineHeight: 1.3 },
    layout: { mode: "stack" },
  };
}

function mapBlock(block: LegacyBlock): ProtoNode | null {
  const p = block.props ?? {};
  const baseStyle: NodeStyle = {};
  if (p.color) baseStyle.color = p.color as string;
  if (p.radius != null) baseStyle.radius = p.radius as number;

  let node: ProtoNode | null = null;
  switch (block.type) {
    case "heading":
      node = mapHeading(block);
      break;
    case "text":
      node = {
        id: block.id || uid("text"),
        type: "text",
        props: { text: p.text ?? "" },
        style: { ...baseStyle, fontSize: p.size ?? 14, fontWeight: p.weight ?? 400, lineHeight: 1.7, align: p.align as any },
      };
      break;
    case "button":
      node = {
        id: block.id || uid("button"),
        type: "button",
        props: { label: p.label ?? p.text ?? "按钮", variant: p.variant ?? "primary", full: p.full ?? false, linkPageId: p.linkPageId },
      };
      break;
    case "image":
      node = {
        id: block.id || uid("image"),
        type: "image",
        props: { src: p.src ?? "", alt: p.alt ?? "", fit: p.fit ?? "cover" },
        style: { ...baseStyle, heightMode: "fixed", height: p.height ?? 200 },
      };
      break;
    case "card":
      node = {
        id: block.id || uid("card"),
        type: "card",
        props: {},
        children: [
          { id: uid("text"), type: "text", props: { text: p.title ?? "卡片标题" }, style: { fontSize: 16, fontWeight: 600, color: "text" } },
          { id: uid("text"), type: "text", props: { text: p.body ?? "" }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.7 } },
        ],
      };
      break;
    case "input":
      node = {
        id: block.id || uid("input"),
        type: "input",
        props: { label: "", placeholder: p.placeholder ?? "请输入", inputType: p.inputType ?? "text" },
      };
      break;
    case "list": {
      const lines = String(p.lines ?? "").split(/\n/).filter(Boolean);
      node = {
        id: block.id || uid("stack"),
        type: "stack",
        props: {},
        layout: { mode: "stack", direction: "column" },
        style: { gap: 10 },
        children: lines.map((line) => ({
          id: uid("text"),
          type: "text",
          props: { text: `${p.ordered ? "· " : "• "}${line}` },
          style: { fontSize: p.size ?? 14, color: "text", lineHeight: 1.6 },
        })),
      };
      break;
    }
    case "divider":
      node = { id: block.id || uid("divider"), type: "divider", props: { thickness: p.thickness ?? 1 } };
      break;
    case "spacer":
      node = { id: block.id || uid("spacer"), type: "spacer", props: {}, style: { heightMode: "fixed", height: 24 } };
      break;
    default:
      node = null;
  }
  if (node && block.frame) {
    const layout: LayoutSpec = { mode: "absolute", x: block.frame.x, y: block.frame.y, w: block.frame.w, h: block.frame.h };
    node.layout = { ...(node.layout ?? {}), ...layout };
  }
  return node;
}

export function migratePage(page: any): ProtoPage {
  const width = page.width ?? 1280;
  const height = page.height ?? 800;
  // 已经是 v3 页面，直接返回
  if (page.root) {
    return { id: page.id ?? uid("page"), name: page.name ?? "页面", width, height, root: page.root };
  }
  const blocks: LegacyBlock[] = page.blocks ?? [];
  const absolute = blocks.filter((b) => b.frame);
  const flow = blocks.filter((b) => !b.frame);
  const flowChildren = flow.map(mapBlock).filter(Boolean) as ProtoNode[];
  const absChildren = absolute.map(mapBlock).filter(Boolean) as ProtoNode[];

  const root: ProtoNode = {
    id: uid("page"),
    type: "frame",
    name: page.name ?? "页面",
    props: {},
    style: { bg: page.background || "bg", padding: page.padding ?? 24, gap: page.gap ?? 16 },
    layout: { mode: "stack", direction: "column" },
    children: [...flowChildren, ...absChildren],
  };
  return { id: page.id ?? uid("page"), name: page.name ?? "页面", width, height, root };
}

export function migrateDoc(input: any): ProtoDoc {
  if (!input) return { version: 3, title: "未命名原型", theme: DEFAULT_THEME, pages: [] };
  if (input.version === 3 && Array.isArray(input.pages)) {
    return {
      version: 3,
      title: input.title ?? "未命名原型",
      theme: input.theme && THEMES[input.theme] ? input.theme : DEFAULT_THEME,
      pages: input.pages.map((p: any) => migratePage(p)),
    };
  }
  const legacy = input as LegacyDoc;
  return {
    version: 3,
    title: legacy.title ?? "未命名原型",
    theme: DEFAULT_THEME,
    pages: (legacy.pages ?? []).map((p) => migratePage(p)),
  };
}
