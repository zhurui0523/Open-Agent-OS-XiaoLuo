/**
 * 小逻原型工坊——自研可视化原型编辑器。
 *
 * 交互参考 Puck，但不依赖任何第三方编辑器：
 *   - 左侧组件库 / 大纲，拖进画布或点选追加
 *   - 中间设备画布，拖拽排序、选中编辑、复制删除
 *   - 右侧属性面板，按组件类型给出中文表单
 *   - 顶部多页签、撤销重做、预览、保存
 *
 * 数据落在 prototypes/<slug>/prototype.json；
 * 旧的 Puck 版 pages[].data.content 会在读取时自动迁移，不丢已有内容。
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, DragEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlignLeft,
  Blocks,
  Copy,
  Download,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  List as ListIcon,
  Minus,
  Monitor,
  Move,
  MoveDown,
  MoveUp,
  MoveVertical,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  Save,
  Settings2,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  TextCursorInput,
  Trash2,
  Type as TypeIcon,
  Undo2,
} from "lucide-react";

/* ---------------- 数据模型 ---------------- */

export type Align = "left" | "center" | "right";
export type BlockKind =
  | "heading"
  | "text"
  | "button"
  | "image"
  | "card"
  | "input"
  | "list"
  | "divider"
  | "spacer";

export type BlockProps = {
  text?: string;
  level?: "h1" | "h2" | "h3";
  align?: Align;
  size?: number;
  color?: string;
  weight?: number;
  label?: string;
  href?: string;
  linkPageId?: string;
  variant?: "primary" | "outline" | "ghost";
  full?: boolean;
  src?: string;
  alt?: string;
  height?: number;
  fit?: "cover" | "contain";
  radius?: number;
  title?: string;
  body?: string;
  tone?: "light" | "brand" | "dark";
  placeholder?: string;
  inputType?: "text" | "email" | "password" | "number";
  lines?: string;
  ordered?: boolean;
  thickness?: number;
};

export type BlockFrame = { x: number; y: number; w: number; h: number };

type AlignGuide = { orientation: "v" | "h"; pos: number };

type AlignBox = { x: number; y: number; w: number; h: number };

function exactComponentGuides(box: AlignBox, siblings: AlignBox[]): AlignGuide[] {
  const v: { pos: number; edge: boolean }[] = [];
  const h: { pos: number; edge: boolean }[] = [];
  const push = (list: { pos: number; edge: boolean }[], pos: number, edge: boolean) => {
    const existing = list.find((item) => Math.abs(item.pos - pos) < 1);
    if (existing) {
      if (edge) existing.edge = true;
      return;
    }
    list.push({ pos, edge });
  };
  for (const sibling of siblings) {
    for (const anchor of [box.x, box.x + box.w]) {
      for (const target of [sibling.x, sibling.x + sibling.w]) {
        if (Math.abs(anchor - target) <= 0.75) push(v, target, true);
      }
    }
    for (const anchor of [box.y, box.y + box.h]) {
      for (const target of [sibling.y, sibling.y + sibling.h]) {
        if (Math.abs(anchor - target) <= 0.75) push(h, target, true);
      }
    }
    if (Math.abs(box.x + box.w / 2 - (sibling.x + sibling.w / 2)) <= 0.75) {
      push(v, sibling.x + sibling.w / 2, false);
    }
    if (Math.abs(box.y + box.h / 2 - (sibling.y + sibling.h / 2)) <= 0.75) {
      push(h, sibling.y + sibling.h / 2, false);
    }
  }
  const take = (list: { pos: number; edge: boolean }[]) =>
    [...list]
      .sort((a, b) => Number(b.edge) - Number(a.edge) || a.pos - b.pos)
      .slice(0, 2)
      .sort((a, b) => a.pos - b.pos)
      .map((item) => item.pos);
  return [
    ...take(v).map((pos) => ({ orientation: "v" as const, pos })),
    ...take(h).map((pos) => ({ orientation: "h" as const, pos })),
  ];
}

export type PrototypeBlock = { id: string; type: BlockKind; props: BlockProps; frame?: BlockFrame };

export type PrototypePage = {
  id: string;
  name: string;
  background: string;
  padding: number;
  gap: number;
  width?: number;
  height?: number;
  blocks: PrototypeBlock[];
};

export type PrototypeDoc = {
  version: 2;
  title: string;
  pages: PrototypePage[];
};

function uid(prefix: string) {
  const rnd =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return prefix + "-" + rnd;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ---------------- 组件定义 ---------------- */

type FieldKind = "text" | "textarea" | "number" | "select" | "color" | "toggle" | "page";
type FieldDef = {
  key: keyof BlockProps;
  label: string;
  kind: FieldKind;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  placeholder?: string;
};

type BlockDef = {
  label: string;
  hint: string;
  group: "基础" | "内容" | "布局";
  icon: ReactNode;
  defaults: BlockProps;
  fields: FieldDef[];
  summary: (p: BlockProps) => string;
};

const ALIGN_OPTIONS: { value: string; label: string }[] = [
  { value: "left", label: "左对齐" },
  { value: "center", label: "居中" },
  { value: "right", label: "右对齐" },
];

const BLOCK_DEFS: Record<BlockKind, BlockDef> = {
  heading: {
    label: "页面标题",
    hint: "首屏大标题",
    group: "基础",
    icon: <TypeIcon size={15} />,
    defaults: { text: "页面标题", level: "h1", align: "left", color: "#17161c" },
    fields: [
      { key: "text", label: "标题文案", kind: "textarea" },
      {
        key: "level",
        label: "标题层级",
        kind: "select",
        options: [
          { value: "h1", label: "主标题" },
          { value: "h2", label: "二级标题" },
          { value: "h3", label: "三级标题" },
        ],
      },
      { key: "align", label: "对齐", kind: "select", options: ALIGN_OPTIONS },
      { key: "color", label: "文字颜色", kind: "color" },
    ],
    summary: (p) => p.text || "页面标题",
  },
  text: {
    label: "正文",
    hint: "段落说明",
    group: "基础",
    icon: <AlignLeft size={15} />,
    defaults: {
      text: "从这里开始搭建你的产品原型。写清这一屏要让用户看到什么、接下来做什么。",
      size: 15,
      align: "left",
      color: "#4e4c5c",
    },
    fields: [
      { key: "text", label: "正文内容", kind: "textarea" },
      { key: "size", label: "字号", kind: "number", min: 11, max: 34 },
      { key: "align", label: "对齐", kind: "select", options: ALIGN_OPTIONS },
      { key: "color", label: "文字颜色", kind: "color" },
    ],
    summary: (p) => p.text || "正文",
  },
  button: {
    label: "按钮",
    hint: "主操作入口",
    group: "基础",
    icon: <Square size={15} />,
    defaults: { label: "主要按钮", variant: "primary", align: "left", full: false, linkPageId: "" },
    fields: [
      { key: "label", label: "按钮文案", kind: "text", placeholder: "例如：立即生成" },
      {
        key: "variant",
        label: "样式",
        kind: "select",
        options: [
          { value: "primary", label: "主按钮" },
          { value: "outline", label: "描边按钮" },
          { value: "ghost", label: "文字按钮" },
        ],
      },
      { key: "align", label: "对齐", kind: "select", options: ALIGN_OPTIONS },
      { key: "full", label: "占满整行", kind: "toggle" },
      { key: "linkPageId", label: "点击跳转页面", kind: "page" },
      { key: "href", label: "外部链接（选填）", kind: "text", placeholder: "https://" },
    ],
    summary: (p) => p.label || "按钮",
  },
  image: {
    label: "图片",
    hint: "插图或商品图",
    group: "内容",
    icon: <ImageIcon size={15} />,
    defaults: { src: "", alt: "图片", height: 180, fit: "cover", radius: 12, align: "left" },
    fields: [
      { key: "src", label: "图片地址", kind: "text", placeholder: "https:// 或 data:image" },
      { key: "alt", label: "替代文字", kind: "text" },
      { key: "height", label: "高度", kind: "number", min: 80, max: 520 },
      { key: "radius", label: "圆角", kind: "number", min: 0, max: 40 },
      {
        key: "fit",
        label: "填充方式",
        kind: "select",
        options: [
          { value: "cover", label: "裁剪填满" },
          { value: "contain", label: "完整显示" },
        ],
      },
      { key: "align", label: "对齐", kind: "select", options: ALIGN_OPTIONS },
    ],
    summary: (p) => p.alt || "图片",
  },
  card: {
    label: "卡片",
    hint: "信息分组",
    group: "内容",
    icon: <LayoutTemplate size={15} />,
    defaults: {
      title: "卡片标题",
      body: "把相关信息和操作放在一张卡片里，层级更清楚。",
      tone: "light",
    },
    fields: [
      { key: "title", label: "卡片标题", kind: "text" },
      { key: "body", label: "卡片内容", kind: "textarea" },
      {
        key: "tone",
        label: "配色",
        kind: "select",
        options: [
          { value: "light", label: "浅色" },
          { value: "brand", label: "品牌色" },
          { value: "dark", label: "深色" },
        ],
      },
    ],
    summary: (p) => p.title || "卡片",
  },
  input: {
    label: "输入框",
    hint: "表单字段",
    group: "内容",
    icon: <TextCursorInput size={15} />,
    defaults: { label: "输入标题", placeholder: "请输入内容", inputType: "text" },
    fields: [
      { key: "label", label: "字段名称", kind: "text" },
      { key: "placeholder", label: "占位提示", kind: "text" },
      {
        key: "inputType",
        label: "输入类型",
        kind: "select",
        options: [
          { value: "text", label: "文本" },
          { value: "email", label: "邮箱" },
          { value: "password", label: "密码" },
          { value: "number", label: "数字" },
        ],
      },
    ],
    summary: (p) => p.label || "输入框",
  },
  list: {
    label: "列表",
    hint: "要点清单",
    group: "内容",
    icon: <ListIcon size={15} />,
    defaults: { lines: "自动生成\n多端预览\n保存到工作区", ordered: false, size: 14, color: "#3a3848" },
    fields: [
      { key: "lines", label: "列表内容（每行一项）", kind: "textarea" },
      { key: "ordered", label: "使用序号", kind: "toggle" },
      { key: "size", label: "字号", kind: "number", min: 11, max: 28 },
      { key: "color", label: "文字颜色", kind: "color" },
    ],
    summary: (p) => (p.lines || "列表").split("\n")[0],
  },
  divider: {
    label: "分隔线",
    hint: "拉开内容层次",
    group: "布局",
    icon: <Minus size={15} />,
    defaults: { color: "#e9e9f0", thickness: 1 },
    fields: [
      { key: "color", label: "颜色", kind: "color" },
      { key: "thickness", label: "粗细", kind: "number", min: 1, max: 8 },
    ],
    summary: () => "分隔线",
  },
  spacer: {
    label: "间距",
    hint: "留白与呼吸感",
    group: "布局",
    icon: <MoveVertical size={15} />,
    defaults: { height: 24 },
    fields: [{ key: "height", label: "高度", kind: "number", min: 4, max: 160 }],
    summary: (p) => `${p.height ?? 24}px 间距`,
  },
};

const BLOCK_KINDS = Object.keys(BLOCK_DEFS) as BlockKind[];

export const BLOCK_MIME = "application/x-xiaoluo-block";
export const BLOCK_MOVE_MIME = "application/x-xiaoluo-block-move";

function makeBlock(type: BlockKind): PrototypeBlock {
  return { id: uid(type), type, props: clone(BLOCK_DEFS[type].defaults) };
}

function blockDefaultHeight(block: PrototypeBlock): number {
  const p = block.props;
  switch (block.type) {
    case "heading":
      return p.level === "h3" ? 28 : p.level === "h2" ? 36 : 44;
    case "text":
      return 76;
    case "button":
      return 42;
    case "image":
      return Math.max(80, p.height ?? 180);
    case "card":
      return 116;
    case "input":
      return 72;
    case "list":
      return Math.max(60, (p.lines ?? "").split("\n").length * 26 + 8);
    case "divider":
      return Math.max(6, p.thickness ?? 1);
    case "spacer":
      return Math.max(8, p.height ?? 24);
    default:
      return 60;
  }
}

function blockMinHeight(block: PrototypeBlock): number {
  switch (block.type) {
    case "heading":
      return block.props.level === "h3" ? 22 : block.props.level === "h2" ? 26 : 32;
    case "text":
      return 40;
    case "button":
      return 42;
    case "image":
      return 60;
    case "card":
      return 116;
    case "input":
      return 56;
    case "list":
      return 44;
    case "divider":
      return Math.max(4, block.props.thickness ?? 1);
    case "spacer":
      return 8;
    default:
      return 40;
  }
}

function pageHasFreeLayout(page: PrototypePage): boolean {
  return page.blocks.length > 0 && page.blocks.every((b) => Boolean(b.frame));
}

function pageFreeHeight(page: PrototypePage): number {
  return page.blocks.reduce((max, block) => {
    const f = block.frame;
    if (!f) return max;
    return Math.max(max, f.y + Math.max(8, f.h || blockDefaultHeight(block)));
  }, 0);
}

function clampFrame(frame: BlockFrame): BlockFrame {
  return {
    x: Math.max(0, Math.min(4000, Math.round(frame.x * 10) / 10)),
    y: Math.max(0, Math.min(8000, Math.round(frame.y * 10) / 10)),
    w: Math.max(8, Math.min(100, Math.round(frame.w * 10) / 10)),
    h: Math.max(8, Math.min(4000, Math.round(frame.h * 10) / 10)),
  };
}

function seedFrames(blocks: PrototypeBlock[], gap: number): PrototypeBlock[] {
  if (blocks.length && blocks.every((b) => b.frame)) return blocks;
  let cursor = 0;
  return blocks.map((block) => {
    if (block.frame) {
      cursor = Math.max(cursor, block.frame.y + block.frame.h + gap);
      return block;
    }
    const frame: BlockFrame = { x: 0, y: cursor, w: 100, h: blockDefaultHeight(block) };
    cursor += frame.h + gap;
    return { ...block, frame };
  });
}

function makePage(name: string, withStarter = true, width = 375, height = 812): PrototypePage {
  const blocks: PrototypeBlock[] = withStarter
    ? [
        {
          id: uid("heading"),
          type: "heading",
          props: { ...BLOCK_DEFS.heading.defaults },
        },
        {
          id: uid("text"),
          type: "text",
          props: { ...BLOCK_DEFS.text.defaults },
        },
        {
          id: uid("button"),
          type: "button",
          props: { ...BLOCK_DEFS.button.defaults },
        },
      ]
    : [];
  return { id: uid("page"), name, background: "#ffffff", padding: 26, gap: 16, width, height, blocks: seedFrames(blocks, 16) };
}

export function makePrototypeDoc(title = "未命名原型"): PrototypeDoc {
  return { version: 2, title, pages: [makePage("首页")] };
}

/* ---------------- 读取 / 迁移 ---------------- */

const OLD_TYPE_MAP: Record<string, BlockKind> = {
  页面标题: "heading",
  正文: "text",
  按钮: "button",
  图片: "image",
  卡片: "card",
  分隔线: "divider",
  间距: "spacer",
};

function normalizeBlock(raw: unknown): PrototypeBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { id?: unknown; type?: unknown; props?: unknown; frame?: unknown };
  const type =
    typeof row.type === "string" && BLOCK_KINDS.includes(row.type as BlockKind)
      ? (row.type as BlockKind)
      : typeof row.type === "string"
        ? OLD_TYPE_MAP[row.type]
        : null;
  if (!type) return null;
  const incoming = row.props && typeof row.props === "object" ? (row.props as BlockProps) : {};
  const rawFrame = row.frame && typeof row.frame === "object" ? (row.frame as Partial<BlockFrame>) : null;
  const frame =
    rawFrame &&
    typeof rawFrame.x === "number" &&
    typeof rawFrame.y === "number" &&
    typeof rawFrame.w === "number" &&
    typeof rawFrame.h === "number"
      ? clampFrame({ x: rawFrame.x, y: rawFrame.y, w: rawFrame.w, h: rawFrame.h })
      : undefined;
  const block: PrototypeBlock = {
    id: typeof row.id === "string" && row.id ? row.id : uid(type),
    type,
    props: { ...BLOCK_DEFS[type].defaults, ...incoming },
  };
  if (frame) {
    block.frame = { ...frame, h: Math.max(blockMinHeight(block), frame.h) };
  }
  return block;
}

function normalizePage(raw: unknown, index: number): PrototypePage | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    id?: unknown;
    name?: unknown;
    background?: unknown;
    padding?: unknown;
    gap?: unknown;
    width?: unknown;
    height?: unknown;
    blocks?: unknown;
    data?: { content?: unknown };
  };
  let blocks: PrototypeBlock[] = [];
  if (Array.isArray(row.blocks)) {
    blocks = row.blocks.map(normalizeBlock).filter((b): b is PrototypeBlock => Boolean(b));
  } else if (row.data && Array.isArray(row.data.content)) {
    // 旧 Puck 格式迁移
    blocks = row.data.content.map(normalizeBlock).filter((b): b is PrototypeBlock => Boolean(b));
  }
  const pageGap = typeof row.gap === "number" ? Math.max(0, Math.min(60, row.gap)) : 16;
  const pageWidth = typeof row.width === "number" ? Math.max(200, Math.min(4000, Math.round(row.width))) : undefined;
  const pageHeight = typeof row.height === "number" ? Math.max(200, Math.min(4000, Math.round(row.height))) : undefined;
  return {
    id: typeof row.id === "string" && row.id ? row.id : uid("page"),
    name: typeof row.name === "string" && row.name ? row.name : "页面 " + (index + 1),
    background: typeof row.background === "string" ? row.background : "#ffffff",
    padding: typeof row.padding === "number" ? Math.max(0, Math.min(80, row.padding)) : 26,
    gap: pageGap,
    ...(pageWidth !== undefined ? { width: pageWidth } : {}),
    ...(pageHeight !== undefined ? { height: pageHeight } : {}),
    blocks: seedFrames(blocks, pageGap),
  };
}

export function parsePrototypeDoc(content: string): PrototypeDoc | null {
  try {
    const raw = JSON.parse(content) as { title?: unknown; pages?: unknown; version?: unknown } | null;
    if (!raw || !Array.isArray(raw.pages)) return null;
    // v3（Scene Graph）文档由 prototype/v3-io.ts 负责读取。
    // 旧解析器会把 v3 归一化成空 blocks，再保存就会清空原型，所以必须在这里挡住。
    if (raw.version === 3 || raw.pages.some((p) => Boolean(p && typeof p === "object" && "root" in (p as Record<string, unknown>)))) {
      return null;
    }
    const pages = raw.pages
      .map((p, i) => normalizePage(p, i))
      .filter((p): p is PrototypePage => Boolean(p));
    if (!pages.length) return null;
    return {
      version: 2,
      title: typeof raw.title === "string" && raw.title ? raw.title : "未命名原型",
      pages,
    };
  } catch {
    return null;
  }
}

async function fsRead(path: string): Promise<string> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "read", path, opts: { limit: 2000 } }),
  });
  const data = (await resp.json().catch(() => ({}))) as { content?: string; error?: string };
  if (!resp.ok) throw new Error(data.error ?? "读取失败 (" + resp.status + ")");
  return data.content ?? "";
}

async function fsWrite(path: string, content: string): Promise<void> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "write", path, content }),
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) throw new Error(data.error ?? "保存失败 (" + resp.status + ")");
}

export async function loadPrototypeDoc(slug: string): Promise<PrototypeDoc | null> {
  if (!slug) return null;
  try {
    return parsePrototypeDoc(await fsRead("prototypes/" + slug + "/prototype.json"));
  } catch {
    return null;
  }
}

export async function savePrototypeDoc(slug: string, doc: PrototypeDoc): Promise<void> {
  await fsWrite("prototypes/" + slug + "/prototype.json", JSON.stringify(doc));
}

/* ---------------- 渲染 ---------------- */

function EditableText({
  value,
  onChange,
  placeholder,
  multiline = false,
  style,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const focusedRef = useRef(false);

  // 不用 React 托管 contentEditable 的子节点：否则每次输入提交都会重写 DOM，
  // 光标被重置到开头，连续输入会变成倒序。只在未聚焦时同步外部值。
  const assignRef = useCallback(
    (el: HTMLSpanElement | null) => {
      ref.current = el;
      if (el && !focusedRef.current && el.textContent !== value) {
        el.textContent = value;
      }
    },
    [value],
  );

  return (
    <span
      ref={assignRef}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={placeholder}
      data-placeholder={placeholder}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        if (ref.current && ref.current.textContent !== value) ref.current.textContent = value;
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onInput={(e) => {
        let next = e.currentTarget.innerText;
        if (!multiline) next = next.replace(/\n/g, "");
        onChange(next);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (!multiline && e.key === "Enter")) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      style={{
        display: "block",
        minWidth: 12,
        minHeight: "1em",
        outline: "none",
        cursor: "text",
        whiteSpace: multiline ? "pre-wrap" : "normal",
        wordBreak: "break-word",
        ...style,
      }}
    />
  );
}

type RenderCtx = {
  onProp?: (key: keyof BlockProps, value: string) => void;
  onNavigate?: (pageId: string) => void;
  fill?: boolean;
};

function alignBox(align: Align | undefined): { textAlign: Align } {
  return { textAlign: align ?? "left" };
}

function renderBlockContent(block: PrototypeBlock, ctx?: RenderCtx): ReactNode {
  const p = block.props;
  const onProp = ctx?.onProp;
  switch (block.type) {
    case "heading": {
      const size = p.level === "h3" ? 20 : p.level === "h2" ? 26 : 32;
      return (
        <div
          style={{
            fontSize: size,
            lineHeight: 1.25,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            color: p.color ?? "#17161c",
            textAlign: p.align ?? "left",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {onProp ? (
            <EditableText
              value={p.text ?? ""}
              placeholder="页面标题"
              multiline
              onChange={(value) => onProp("text", value)}
            />
          ) : (
            p.text || "页面标题"
          )}
        </div>
      );
    }
    case "text":
      return (
        <div
          style={{
            fontSize: p.size ?? 15,
            lineHeight: 1.75,
            color: p.color ?? "#4e4c5c",
            textAlign: p.align ?? "left",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {onProp ? (
            <EditableText
              value={p.text ?? ""}
              placeholder="正文内容"
              multiline
              onChange={(value) => onProp("text", value)}
            />
          ) : (
            p.text || "正文内容"
          )}
        </div>
      );
    case "button": {
      const variant = p.variant ?? "primary";
      const base =
        variant === "primary"
          ? { background: "#733ee4", color: "#fff", border: "1px solid #733ee4" }
          : variant === "outline"
            ? { background: "#fff", color: "#733ee4", border: "1px solid #ded2fa" }
            : { background: "transparent", color: "#733ee4", border: "1px solid transparent" };
      return (
        <div style={{ ...alignBox(p.align), height: ctx?.fill ? "100%" : undefined }}>
          <span
            onClick={(e) => {
              if (ctx?.onNavigate && p.linkPageId) {
                e.stopPropagation();
                ctx.onNavigate(p.linkPageId);
              }
            }}
            style={{
              display: p.full ? "flex" : "inline-flex",
              width: p.full ? "100%" : undefined,
              height: ctx?.fill ? "100%" : undefined,
              justifyContent: "center",
              alignItems: "center",
              minHeight: 42,
              padding: "0 20px",
              borderRadius: 10,
              fontSize: 14,
              fontWeight: 600,
              cursor: ctx?.onNavigate && p.linkPageId ? "pointer" : "inherit",
              ...base,
            }}
          >
            {onProp ? (
              <EditableText
                value={p.label ?? ""}
                placeholder="主要按钮"
                onChange={(value) => onProp("label", value)}
                style={{ textAlign: "center" }}
              />
            ) : (
              p.label || "主要按钮"
            )}
          </span>
        </div>
      );
    }
    case "image":
      return (
        <div style={{ ...alignBox(p.align), height: ctx?.fill ? "100%" : undefined }}>
          {p.src ? (
            <img
              src={p.src}
              alt={p.alt ?? ""}
              style={{
                display: "block",
                width: "100%",
                maxWidth: "100%",
                height: ctx?.fill ? "100%" : p.height ?? 180,
                objectFit: p.fit ?? "cover",
                borderRadius: p.radius ?? 12,
                marginLeft: p.align === "center" ? "auto" : p.align === "right" ? "auto" : 0,
              }}
            />
          ) : (
            <div
              style={{
                height: ctx?.fill ? "100%" : p.height ?? 180,
                borderRadius: p.radius ?? 12,
                border: "1px dashed #d9d8e2",
                background: "#fafafc",
                color: "#9694a4",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                fontSize: 13,
              }}
            >
              <ImageIcon size={18} /> 填入图片地址后显示
            </div>
          )}
        </div>
      );
    case "card": {
      const tone =
        p.tone === "brand"
          ? { background: "#f0ecfc", border: "1px solid #ded2fa", title: "#4a268f", body: "#6130ce" }
          : p.tone === "dark"
            ? { background: "#17161c", border: "1px solid #17161c", title: "#fafafb", body: "#d9d8e2" }
            : { background: "#fafafc", border: "1px solid #e7e7ef", title: "#17161c", body: "#6b6979" };
      return (
        <div
          style={{
            background: tone.background,
            border: tone.border,
            borderRadius: 14,
            padding: "18px 20px",
            boxSizing: "border-box",
            height: ctx?.fill ? "100%" : undefined,
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 700, color: tone.title }}>
            {onProp ? (
              <EditableText
                value={p.title ?? ""}
                placeholder="卡片标题"
                onChange={(value) => onProp("title", value)}
              />
            ) : (
              p.title || "卡片标题"
            )}
          </div>
          <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.7, color: tone.body, whiteSpace: "pre-wrap" }}>
            {onProp ? (
              <EditableText
                value={p.body ?? ""}
                placeholder="卡片内容"
                multiline
                onChange={(value) => onProp("body", value)}
              />
            ) : (
              p.body || "卡片内容"
            )}
          </div>
        </div>
      );
    }
    case "input":
      return (
        <label style={{ display: "block" }}>
          <span style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 7 }}>
            {onProp ? (
              <EditableText
                value={p.label ?? ""}
                placeholder="输入标题"
                onChange={(value) => onProp("label", value)}
              />
            ) : (
              p.label || "输入标题"
            )}
          </span>
          <span
            style={{
              display: "flex",
              alignItems: "center",
              height: 42,
              padding: "0 12px",
              border: "1px solid #d9dce3",
              borderRadius: 9,
              background: "#fff",
              color: "#a2a0ae",
              fontSize: 13,
            }}
          >
            {onProp ? (
              <EditableText
                value={p.placeholder ?? ""}
                placeholder="请输入内容"
                onChange={(value) => onProp("placeholder", value)}
                style={{ width: "100%" }}
              />
            ) : (
              p.placeholder || "请输入内容"
            )}
          </span>
        </label>
      );
    case "list": {
      const lines = (p.lines || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const Tag = p.ordered ? "ol" : "ul";
      return (
        <Tag
          style={{
            margin: 0,
            paddingLeft: 20,
            color: p.color ?? "#3a3848",
            fontSize: p.size ?? 14,
            lineHeight: 1.9,
          }}
        >
          {(lines.length ? lines : ["列表内容"]).map((line, i) => (
            <li key={block.id + "-" + i} style={{ whiteSpace: "pre-wrap" }}>
              {line}
            </li>
          ))}
        </Tag>
      );
    }
    case "divider":
      return <div style={{ height: p.thickness ?? 1, background: p.color ?? "#e9e9f0", width: "100%" }} />;
    case "spacer":
      return <div style={{ height: p.height ?? 24 }} />;
    default:
      return null;
  }
}

/* ---------------- 导出独立 HTML ---------------- */

function escapeHtml(value: string | undefined) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value: string | undefined) {
  return escapeHtml(value).replace(/\n/g, "&#10;");
}

function blockToHtml(block: PrototypeBlock, fill = false): string {
  const p = block.props;
  switch (block.type) {
    case "heading": {
      const size = p.level === "h3" ? 20 : p.level === "h2" ? 26 : 32;
      return `<h2 style="margin:0;font-size:${size}px;line-height:1.25;font-weight:700;letter-spacing:-0.02em;color:${p.color ?? "#17161c"};text-align:${p.align ?? "left"};white-space:pre-wrap;word-break:break-word">${escapeHtml(p.text)}</h2>`;
    }
    case "text":
      return `<div style="font-size:${p.size ?? 15}px;line-height:1.75;color:${p.color ?? "#4e4c5c"};text-align:${p.align ?? "left"};white-space:pre-wrap;word-break:break-word">${escapeHtml(p.text)}</div>`;
    case "button": {
      const variant = p.variant ?? "primary";
      const css =
        variant === "primary"
          ? "background:#733ee4;color:#fff;border:1px solid #733ee4"
          : variant === "outline"
            ? "background:#fff;color:#733ee4;border:1px solid #ded2fa"
            : "background:transparent;color:#733ee4;border:1px solid transparent";
      const style = `display:${p.full ? "flex" : "inline-flex"};width:${p.full ? "100%" : "auto"};justify-content:center;align-items:center;min-height:42px;padding:0 20px;border-radius:10px;font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;${css}`;
      if (p.linkPageId) {
        return `<div style="text-align:${p.align ?? "left"}"><button type="button" data-goto="${escapeAttr(p.linkPageId)}" style="${style};font-family:inherit">${escapeHtml(p.label || "主要按钮")}</button></div>`;
      }
      if (p.href) {
        return `<div style="text-align:${p.align ?? "left"}"><a href="${escapeAttr(p.href)}" target="_blank" rel="noreferrer" style="${style};font-family:inherit">${escapeHtml(p.label || "主要按钮")}</a></div>`;
      }
      return `<div style="text-align:${p.align ?? "left"}"><span style="${style}">${escapeHtml(p.label || "主要按钮")}</span></div>`;
    }
    case "image":
      if (!p.src) {
        return `<div style="height:${fill ? "100%" : `${p.height ?? 180}px`};border-radius:${p.radius ?? 12}px;border:1px dashed #d9d8e2;background:#fafafc;color:#9694a4;display:flex;align-items:center;justify-content:center;font-size:13px">图片占位 ${escapeHtml(p.alt)}</div>`;
      }
      return `<img src="${escapeAttr(p.src)}" alt="${escapeAttr(p.alt)}" style="display:block;width:100%;height:${fill ? "100%" : `${p.height ?? 180}px`};object-fit:${p.fit ?? "cover"};border-radius:${p.radius ?? 12}px" />`;
    case "card": {
      const tone =
        p.tone === "brand"
          ? { bg: "#f0ecfc", border: "#ded2fa", title: "#4a268f", body: "#6130ce" }
          : p.tone === "dark"
            ? { bg: "#17161c", border: "#17161c", title: "#fafafb", body: "#d9d8e2" }
            : { bg: "#fafafc", border: "#e7e7ef", title: "#17161c", body: "#6b6979" };
      return `<div style="background:${tone.bg};border:1px solid ${tone.border};border-radius:14px;padding:18px 20px;box-sizing:border-box;${fill ? "height:100%" : ""}"><div style="font-size:16px;font-weight:700;color:${tone.title}">${escapeHtml(p.title)}</div><div style="margin-top:8px;font-size:13px;line-height:1.7;color:${tone.body};white-space:pre-wrap">${escapeHtml(p.body)}</div></div>`;
    }
    case "input":
      return `<label style="display:block"><span style="display:block;font-size:12px;font-weight:600;color:#374151;margin-bottom:7px">${escapeHtml(p.label)}</span><input type="${escapeAttr(p.inputType ?? "text")}" placeholder="${escapeAttr(p.placeholder)}" style="box-sizing:border-box;width:100%;height:42px;padding:0 12px;border:1px solid #d9dce3;border-radius:9px;background:#fff;color:#17161c;font-size:13px;font-family:inherit;outline:none" /></label>`;
    case "list": {
      const lines = (p.lines || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const tag = p.ordered ? "ol" : "ul";
      const lis = (lines.length ? lines : ["列表内容"])
        .map((line) => `<li style="white-space:pre-wrap">${escapeHtml(line)}</li>`)
        .join("");
      return `<${tag} style="margin:0;padding-left:20px;color:${p.color ?? "#3a3848"};font-size:${p.size ?? 14}px;line-height:1.9">${lis}</${tag}>`;
    }
    case "divider":
      return `<div style="height:${p.thickness ?? 1}px;background:${p.color ?? "#e9e9f0"};width:100%"></div>`;
    case "spacer":
      return `<div style="height:${p.height ?? 24}px"></div>`;
    default:
      return "";
  }
}

function blockToPositionedHtml(block: PrototypeBlock): string {
  const inner = blockToHtml(block, Boolean(block.frame));
  if (!block.frame) return `<div>${inner}</div>`;
  const f = block.frame;
  return `<div style="position:absolute;left:${f.x}px;top:${f.y}px;width:${f.w}%;height:${f.h}px;box-sizing:border-box;overflow:hidden;border-radius:6px">${inner}</div>`;
}

export function buildStandaloneHtml(doc: PrototypeDoc): string {
  const firstId = doc.pages[0]?.id ?? "";
  const nav =
    doc.pages.length > 1
      ? `<nav class="xl-nav">${doc.pages
          .map(
            (page) =>
              `<button type="button" data-goto="${escapeAttr(page.id)}" data-nav="${escapeAttr(page.id)}">${escapeHtml(page.name)}</button>`,
          )
          .join("")}</nav>`
      : "";
  const pages = doc.pages
    .map((page) => {
      const free = pageHasFreeLayout(page);
      const blocks = free
        ? `<div style="position:relative;width:100%;height:${Math.max(320, pageFreeHeight(page) + 20)}px">${page.blocks
            .map(blockToPositionedHtml)
            .join("")}</div>`
        : page.blocks.map((block) => blockToHtml(block)).join("");
      return `<section class="xl-page" data-page="${escapeAttr(page.id)}" style="background:${escapeAttr(page.background)};padding:${page.padding}px;gap:${page.gap}px;display:none;position:relative" data-active="${page.id === firstId ? "1" : "0"}">
        ${blocks || '<div class="xl-empty">这一页还没有内容</div>'}
      </section>`;
    })
    .join("");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(doc.title || "小逻原型")}</title>
<style>
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:#eef1f5;color:#17161c;font-family:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
body{padding:28px 16px}
.xl-shell{width:100%;max-width:480px;margin:0 auto;border-radius:24px;background:#fff;box-shadow:0 18px 50px rgba(15,23,42,.14);overflow:hidden}
.xl-nav{display:flex;gap:6px;flex-wrap:wrap;padding:10px 12px;background:#fff;border-bottom:1px solid #eef0f4}
.xl-nav button{border:1px solid #e7e7ef;background:#fff;color:#6b6979;border-radius:999px;padding:5px 11px;font-size:12px;font-family:inherit;cursor:pointer}
.xl-nav button[data-active="1"]{background:#f0ecfc;border-color:#ded2fa;color:#733ee4;font-weight:600}
.xl-page{display:none;flex-direction:column;min-height:calc(100vh - 56px)}
.xl-empty{display:flex;align-items:center;justify-content:center;min-height:240px;color:#9694a4;font-size:13px}
@media(max-width:520px){body{padding:0}.xl-shell{max-width:none;min-height:100vh;border-radius:0;box-shadow:none}.xl-page{min-height:calc(100vh - 48px)}}
</style>
</head>
<body>
<div class="xl-shell">
${nav}
${pages}
</div>
<script>
(function(){
  var pages = Array.prototype.slice.call(document.querySelectorAll('[data-page]'));
  var navs = Array.prototype.slice.call(document.querySelectorAll('[data-nav]'));
  function show(id){
    pages.forEach(function(p){var on=p.getAttribute('data-page')===id; p.style.display=on?'flex':'none';});
    navs.forEach(function(n){n.setAttribute('data-active',n.getAttribute('data-nav')===id?'1':'0');});
    if(history.replaceState){history.replaceState(null,'','#'+encodeURIComponent(id));}
  }
  document.addEventListener('click',function(e){
    var el=e.target.closest && e.target.closest('[data-goto]');
    if(!el) return;
    e.preventDefault();
    var id=el.getAttribute('data-goto');
    if(document.querySelector('[data-page="'+CSS.escape(id)+'"]')) show(id);
  });
  var start=location.hash ? decodeURIComponent(location.hash.slice(1)) : '${escapeAttr(firstId)}';
  if(document.querySelector('[data-page="'+CSS.escape(start)+'"]')) show(start); else show('${escapeAttr(firstId)}');
})();
</script>
</body>
</html>`;
}

/* ---------------- 小工具 ---------------- */

function fieldValueText(value: unknown) {
  if (value === undefined || value === null) return "";
  return String(value);
}

const iconButtonStyle = {
  width: 28,
  height: 28,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  border: "1px solid #e7e7ef",
  borderRadius: 7,
  background: "#fff",
  color: "#4e4c5c",
  cursor: "pointer",
  padding: 0,
} as const;

const toolButtonStyle = {
  height: 29,
  padding: "0 10px",
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  border: "1px solid #d9dce3",
  borderRadius: 7,
  background: "#fff",
  color: "#374151",
  fontSize: 12,
  cursor: "pointer",
  whiteSpace: "nowrap",
} as const;

function IconButton({
  title,
  onClick,
  active,
  disabled,
  children,
}: {
  title: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      style={{
        ...iconButtonStyle,
        ...(active ? { background: "#f0ecfc", borderColor: "#ded2fa", color: "#733ee4" } : {}),
        ...(disabled ? { opacity: 0.38, cursor: "not-allowed" } : {}),
      }}
    >
      {children}
    </button>
  );
}

/* ---------------- 属性控件 ---------------- */

function FieldControl({
  field,
  block,
  pages,
  onChange,
}: {
  field: FieldDef;
  block: PrototypeBlock;
  pages: PrototypePage[];
  onChange: (key: keyof BlockProps, value: string | number | boolean, mode: "group" | "step") => void;
}) {
  const raw = block.props[field.key];
  const valueText = fieldValueText(raw);
  const mode = field.kind === "select" || field.kind === "toggle" ? "step" : "group";
  const inputStyle = {
    width: "100%",
    boxSizing: "border-box" as const,
    border: "1px solid #dfe3ea",
    borderRadius: 7,
    background: "#fff",
    color: "#17161c",
    fontSize: 12,
    padding: "7px 9px",
    outline: "none",
    fontFamily: "inherit",
  };
  const id = "prop-" + block.id + "-" + field.key;
  return (
    <label htmlFor={id} style={{ display: "block", marginBottom: 12 }}>
      <span style={{ display: "block", fontSize: 11, fontWeight: 600, color: "#726f80", marginBottom: 5 }}>
        {field.label}
      </span>
      {field.kind === "textarea" ? (
        <textarea
          id={id}
          value={valueText}
          rows={field.key === "text" || field.key === "body" ? 4 : 3}
          onChange={(e) => onChange(field.key, e.target.value, "group")}
          style={{ ...inputStyle, resize: "vertical", lineHeight: 1.6 }}
        />
      ) : field.kind === "page" ? (
        <select id={id} value={valueText} onChange={(e) => onChange(field.key, e.target.value, "step")} style={inputStyle}>
          <option value="">不跳转</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      ) : field.kind === "select" ? (
        <select id={id} value={valueText} onChange={(e) => onChange(field.key, e.target.value, "step")} style={inputStyle}>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : field.kind === "number" ? (
        <input
          id={id}
          type="number"
          min={field.min}
          max={field.max}
          value={valueText}
          onChange={(e) => onChange(field.key, Number(e.target.value), "group")}
          style={inputStyle}
        />
      ) : field.kind === "color" ? (
        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input
            id={id}
            type="color"
            value={valueText || "#17161c"}
            onChange={(e) => onChange(field.key, e.target.value, "group")}
            style={{ width: 34, height: 30, padding: 2, border: "1px solid #dfe3ea", borderRadius: 7, background: "#fff" }}
          />
          <input
            aria-label={field.label}
            value={valueText}
            onChange={(e) => onChange(field.key, e.target.value, "group")}
            style={{ ...inputStyle, flex: 1 }}
          />
        </span>
      ) : field.kind === "toggle" ? (
        <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "#374151", padding: "5px 0" }}>
          <input type="checkbox" checked={Boolean(raw)} onChange={(e) => onChange(field.key, e.target.checked, "step")} />
          {field.label === "占满整行" ? "按钮横向铺满" : "开启"}
        </label>
      ) : (
        <input
          id={id}
          type="text"
          value={valueText}
          placeholder={field.placeholder}
          onChange={(e) => onChange(field.key, e.target.value, "group")}
          style={inputStyle}
        />
      )}
    </label>
  );
}

/* ---------------- 编辑器 ---------------- */

type Props = {
  slug: string;
  doc: PrototypeDoc;
  onSaved?: (doc: PrototypeDoc) => void;
  projects?: string[];
  onSelectProject?: (slug: string) => void;
  onNewProject?: () => void;
};

type DragState = { kind: "add"; type: BlockKind } | { kind: "move"; id: string } | null;

export function PrototypeStudioEditor({
  slug,
  doc: initial,
  onSaved,
  projects = [],
  onSelectProject,
  onNewProject,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasSurfaceRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PrototypeDoc>(initial);
  const savedDocRef = useRef<PrototypeDoc>(clone(initial));
  const dirtyRef = useRef(false);
  const dragRef = useRef<DragState>(null);
  const pointerDragRef = useRef<{ type: BlockKind; x: number; y: number; active: boolean } | null>(null);
  const pointerDraggedRef = useRef(false);
  const lastHistoryModeRef = useRef<"group" | "step" | null>(null);
  const lastHistoryAtRef = useRef(0);

  const [doc, setDoc] = useState<PrototypeDoc>(initial);
  const [activePageId, setActivePageId] = useState(initial.pages[0]?.id ?? "");
  const [previewPageId, setPreviewPageId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [leftTab, setLeftTab] = useState<"library" | "outline">("library");
  const [device, setDevice] = useState<"phone" | "tablet" | "desktop">("phone");
  const [zoom, setZoom] = useState(1);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("已保存");
  const [dirty, setDirty] = useState(false);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [dragGhost, setDragGhost] = useState<{ type: BlockKind; x: number; y: number } | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const [alignGuides, setAlignGuides] = useState<AlignGuide[]>([]);
  const guideTimerRef = useRef<number | null>(null);
  const guideBlockRef = useRef<string | null>(null);

  const undoRef = useRef<PrototypeDoc[]>([]);
  const redoRef = useRef<PrototypeDoc[]>([]);

  const page = doc.pages.find((p) => p.id === activePageId) ?? doc.pages[0];
  const previewPage = doc.pages.find((p) => p.id === previewPageId) ?? page;
  const freeLayout = Boolean(page && pageHasFreeLayout(page));
  const selected = page?.blocks.find((b) => b.id === selectedId) ?? null;
  const selectedFrame = selected
    ? selected.frame ?? { x: 0, y: 0, w: 100, h: blockDefaultHeight(selected) }
    : null;
  const selectedMinHeight = selected ? blockMinHeight(selected) : 8;
  const selectedIndex = selected ? page.blocks.findIndex((b) => b.id === selected.id) : -1;
  const [actionRect, setActionRect] = useState<{ top: number; left: number; vertical: boolean } | null>(null);

  useEffect(() => {
    if (!selected || preview) {
      setActionRect(null);
      return;
    }
    const update = () => {
      const el = rootRef.current?.querySelector<HTMLElement>('[data-block-id="' + selected.id + '"]');
      const scroller = rootRef.current?.querySelector<HTMLElement>("[data-canvas-scroll]");
      const canvasRect = scroller?.getBoundingClientRect();
      if (!el || !canvasRect) {
        setActionRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      const visible = r.right > canvasRect.left && r.left < canvasRect.right && r.bottom > canvasRect.top && r.top < canvasRect.bottom;
      if (!visible) {
        setActionRect(null);
        return;
      }
      const pad = 6;
      const barWidth = 34;
      const barHeight = 152;
      const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));
      if (r.right + pad + barWidth <= canvasRect.right - pad) {
        const top = clamp(
          r.top + r.height / 2 - barHeight / 2,
          canvasRect.top + pad,
          canvasRect.bottom - barHeight - pad,
        );
        setActionRect({ top, left: r.right + pad, vertical: true });
      } else {
        const w = 150;
        const left = clamp(r.right - w, canvasRect.left + pad, canvasRect.right - w - pad);
        const top = clamp(
          r.top > canvasRect.top + 56 ? r.top - 36 : r.bottom + 8,
          canvasRect.top + pad,
          canvasRect.bottom - 34 - pad,
        );
        setActionRect({ top, left, vertical: false });
      }
    };
    update();
    window.addEventListener("resize", update);
    const scroller = rootRef.current?.querySelector<HTMLElement>("[data-canvas-scroll]");
    scroller?.addEventListener("scroll", update, { passive: true });
    const raf = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", update);
      scroller?.removeEventListener("scroll", update);
    };
  }, [selected?.id, preview, zoom, showLeft, showRight, device, activePageId, doc]);

  useEffect(() => {
    if (!doc.pages.some((p) => p.id === activePageId) && doc.pages[0]) {
      setActivePageId(doc.pages[0].id);
      setSelectedId(null);
    }
  }, [doc, activePageId]);

  useEffect(() => {
    if (selectedId && !page?.blocks.some((b) => b.id === selectedId)) setSelectedId(null);
  }, [page, selectedId]);

  useEffect(() => {
    if (guideBlockRef.current && guideBlockRef.current !== selectedId) {
      setAlignGuides([]);
      guideBlockRef.current = null;
    }
  }, [selectedId]);

  useEffect(
    () => () => {
      if (guideTimerRef.current) window.clearTimeout(guideTimerRef.current);
    },
    [],
  );

  const markDirty = useCallback(() => {
    const changed = JSON.stringify(docRef.current) !== JSON.stringify(savedDocRef.current);
    dirtyRef.current = changed;
    setDirty(changed);
    setStatus(changed ? "有未保存的修改" : "已保存");
  }, []);

  const commit = useCallback(
    (next: PrototypeDoc, record: boolean | "group" | "step" = true) => {
      if (record) {
        const mode = record === "group" ? "group" : "step";
        const now = Date.now();
        const merge =
          mode === "group" &&
          lastHistoryModeRef.current === "group" &&
          now - lastHistoryAtRef.current < 450;
        if (!merge) {
          undoRef.current = [...undoRef.current.slice(-49), clone(docRef.current)];
          redoRef.current = [];
        }
        lastHistoryModeRef.current = mode;
        lastHistoryAtRef.current = now;
      }
      docRef.current = next;
      setDoc(next);
      markDirty();
      setHistoryTick((v) => v + 1);
    },
    [markDirty],
  );

  const patchPage = useCallback(
    (id: string, patch: (p: PrototypePage) => PrototypePage, record: boolean | "group" | "step" = true) => {
      const next = {
        ...docRef.current,
        pages: docRef.current.pages.map((p) => (p.id === id ? patch(p) : p)),
      };
      commit(next, record);
    },
    [commit],
  );

  const setBlockProp = useCallback(
    (
      blockId: string,
      key: keyof BlockProps,
      value: string | number | boolean,
      mode: "group" | "step" = "group",
    ) => {
      patchPage(
        page.id,
        (p) => ({
          ...p,
          blocks: p.blocks.map((b) => (b.id === blockId ? { ...b, props: { ...b.props, [key]: value } } : b)),
        }),
        mode,
      );
    },
    [page?.id, patchPage],
  );

  const setBlockFrame = useCallback(
    (blockId: string, patch: Partial<BlockFrame>, mode: "group" | "step" = "group") => {
      const contentWidth = Math.max(40, (canvasSurfaceRef.current?.getBoundingClientRect().width ?? 343) / (zoom || 1));
      patchPage(
        page.id,
        (p) => ({
          ...p,
          blocks: p.blocks.map((b) => {
            if (b.id !== blockId) return b;
            const base = b.frame ?? { x: 0, y: 0, w: 100, h: blockDefaultHeight(b) };
            const nextW = patch.w ?? base.w;
            const maxX = Math.max(0, contentWidth - (contentWidth * nextW) / 100);
            const x = Math.min(patch.x ?? base.x, maxX);
            const h = Math.max(patch.h ?? base.h, blockMinHeight(b));
            return { ...b, frame: clampFrame({ ...base, ...patch, x, h }) };
          }),
        }),
        mode,
      );
    },
    [page?.id, patchPage, zoom],
  );

  const arrangePage = useCallback(() => {
    let cursor = 0;
    patchPage(page.id, (p) => ({
      ...p,
      blocks: p.blocks.map((b) => {
        const h = b.frame?.h ?? blockDefaultHeight(b);
        const frame = { x: 0, y: cursor, w: 100, h };
        cursor += h + p.gap;
        return { ...b, frame };
      }),
    }));
    setStatus("已纵向整理");
  }, [page?.id, patchPage]);

  const pushLayoutHistory = useCallback(() => {
    undoRef.current = [...undoRef.current.slice(-49), clone(docRef.current)];
    redoRef.current = [];
    lastHistoryModeRef.current = null;
    setHistoryTick((v) => v + 1);
  }, []);

  const startFrameDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, block: PrototypeBlock) => {
      if (!block.frame) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedId(block.id);
      setPreview(false);
      const start = { ...block.frame };
      const startX = event.clientX;
      const startY = event.clientY;
      const surface = canvasSurfaceRef.current;
      const contentWidth = Math.max(40, (surface?.getBoundingClientRect().width ?? 343) / (zoom || 1));
      const maxX = Math.max(0, contentWidth - (contentWidth * start.w) / 100);
      const blockW = (contentWidth * start.w) / 100;
      const surfaceHeight = (surface?.getBoundingClientRect().height ?? 700) / (zoom || 1);
      const siblings = page.blocks
        .filter((b) => b.id !== block.id && b.frame)
        .map((b) => ({
          x: b.frame!.x,
          y: b.frame!.y,
          w: (contentWidth * b.frame!.w) / 100,
          h: b.frame!.h,
        }));
      const vTargets = [
        { pos: 0, sibling: false },
        { pos: contentWidth / 2, sibling: false },
        { pos: contentWidth, sibling: false },
        ...siblings.flatMap((s) => [
          { pos: s.x, sibling: true },
          { pos: s.x + s.w / 2, sibling: true },
          { pos: s.x + s.w, sibling: true },
        ]),
      ];
      const hTargets = [
        { pos: 0, sibling: false },
        { pos: surfaceHeight / 2, sibling: false },
        { pos: surfaceHeight, sibling: false },
        ...siblings.flatMap((s) => [
          { pos: s.y, sibling: true },
          { pos: s.y + s.h / 2, sibling: true },
          { pos: s.y + s.h, sibling: true },
        ]),
      ];
      const threshold = 6 / (zoom || 1);
      const snap = (proposedX: number, proposedY: number) => {
        let bestX: { delta: number; pos: number; sibling: boolean } | null = null;
        for (const target of vTargets) {
          for (const anchor of [proposedX, proposedX + blockW / 2, proposedX + blockW]) {
            const delta = target.pos - anchor;
            if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) {
              bestX = { delta, pos: target.pos, sibling: target.sibling };
            }
          }
        }
        let bestY: { delta: number; pos: number; sibling: boolean } | null = null;
        for (const target of hTargets) {
          for (const anchor of [proposedY, proposedY + start.h / 2, proposedY + start.h]) {
            const delta = target.pos - anchor;
            if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) {
              bestY = { delta, pos: target.pos, sibling: target.sibling };
            }
          }
        }
        const x = Math.max(0, Math.min(maxX, proposedX + (bestX?.delta ?? 0)));
        const y = Math.max(0, proposedY + (bestY?.delta ?? 0));
        const collectGuides = (
          orientation: "v" | "h",
          targets: { pos: number; sibling: boolean }[],
          anchors: number[],
          best: { pos: number; sibling: boolean } | null,
        ) => {
          if (!best) return [];
          const positions = [best.pos];
          const opposite = targets
            .filter((t) => t.sibling !== best.sibling && !positions.includes(t.pos))
            .filter((t) => anchors.some((a) => Math.abs(a - t.pos) <= 0.75))
            .sort((a, b) => {
              const da = Math.min(...anchors.map((anchor) => Math.abs(anchor - a.pos)));
              const db = Math.min(...anchors.map((anchor) => Math.abs(anchor - b.pos)));
              return da - db;
            })[0];
          if (opposite) positions.push(opposite.pos);
          return positions.map((pos) => ({ orientation, pos }));
        };
        return {
          x,
          y,
          guides: [
            ...collectGuides("v", vTargets, [x, x + blockW / 2, x + blockW], bestX),
            ...collectGuides("h", hTargets, [y, y + start.h / 2, y + start.h], bestY),
          ],
        };
      };
      pushLayoutHistory();
      if (guideTimerRef.current) {
        window.clearTimeout(guideTimerRef.current);
        guideTimerRef.current = null;
      }
      guideBlockRef.current = null;
      setAlignGuides([]);
      let lastPos = { x: start.x, y: start.y };
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / (zoom || 1);
        const dy = (ev.clientY - startY) / (zoom || 1);
        const snapped = snap(start.x + dx, start.y + dy);
        const x = snapped.x;
        const y = snapped.y;
        lastPos = { x, y };
        setAlignGuides(snapped.guides);
        patchPage(
          page.id,
          (p) => ({
            ...p,
            blocks: p.blocks.map((b) =>
              b.id === block.id && b.frame ? { ...b, frame: clampFrame({ ...b.frame, x, y }) } : b,
            ),
          }),
          false,
        );
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (guideTimerRef.current) window.clearTimeout(guideTimerRef.current);
        const componentGuides = exactComponentGuides(
          { x: lastPos.x, y: lastPos.y, w: blockW, h: start.h },
          siblings,
        );
        if (componentGuides.length) {
          setAlignGuides(componentGuides);
          guideBlockRef.current = block.id;
        } else {
          guideBlockRef.current = null;
          guideTimerRef.current = window.setTimeout(() => {
            setAlignGuides([]);
            guideTimerRef.current = null;
          }, 700);
        }
        setStatus("已调整位置");
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [page, patchPage, pushLayoutHistory, zoom],
  );

  const startFrameResize = useCallback(
    (event: ReactPointerEvent<HTMLElement>, block: PrototypeBlock) => {
      if (!block.frame) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedId(block.id);
      setPreview(false);
      const start = { ...block.frame };
      const startX = event.clientX;
      const startY = event.clientY;
      const surface = canvasSurfaceRef.current;
      const contentWidth = Math.max(40, (surface?.getBoundingClientRect().width ?? 343) / (zoom || 1));
      const maxW = Math.max(8, 100 - (start.x / contentWidth) * 100);
      const minH = blockMinHeight(block);
      const surfaceHeight = (surface?.getBoundingClientRect().height ?? 700) / (zoom || 1);
      const siblings = page.blocks
        .filter((b) => b.id !== block.id && b.frame)
        .map((b) => ({
          x: b.frame!.x,
          y: b.frame!.y,
          w: (contentWidth * b.frame!.w) / 100,
          h: b.frame!.h,
        }));
      const vTargets = [
        { pos: 0, sibling: false },
        { pos: contentWidth / 2, sibling: false },
        { pos: contentWidth, sibling: false },
        ...siblings.flatMap((s) => [
          { pos: s.x, sibling: true },
          { pos: s.x + s.w / 2, sibling: true },
          { pos: s.x + s.w, sibling: true },
        ]),
      ];
      const hTargets = [
        { pos: 0, sibling: false },
        { pos: surfaceHeight / 2, sibling: false },
        { pos: surfaceHeight, sibling: false },
        ...siblings.flatMap((s) => [
          { pos: s.y, sibling: true },
          { pos: s.y + s.h / 2, sibling: true },
          { pos: s.y + s.h, sibling: true },
        ]),
      ];
      const threshold = 6 / (zoom || 1);
      const staticV = vTargets.filter((t) => t.sibling && Math.abs(t.pos - start.x) <= 0.75).map((t) => t.pos);
      const staticH = hTargets.filter((t) => t.sibling && Math.abs(t.pos - start.y) <= 0.75).map((t) => t.pos);
      pushLayoutHistory();
      if (guideTimerRef.current) {
        window.clearTimeout(guideTimerRef.current);
        guideTimerRef.current = null;
      }
      guideBlockRef.current = null;
      setAlignGuides([]);
      let lastSize = { w: (contentWidth * start.w) / 100, h: start.h };
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / (zoom || 1);
        const dy = (ev.clientY - startY) / (zoom || 1);
        const rawW = start.w + (dx / contentWidth) * 100;
        const rawRight = start.x + (rawW / 100) * contentWidth;
        let bestV: { delta: number; pos: number } | null = null;
        for (const target of vTargets) {
          const delta = target.pos - rawRight;
          if (Math.abs(delta) <= threshold && (!bestV || Math.abs(delta) < Math.abs(bestV.delta))) {
            bestV = { delta, pos: target.pos };
          }
        }
        const w = Math.max(8, Math.min(maxW, rawW + (bestV ? (bestV.delta / contentWidth) * 100 : 0)));
        const rawH = start.h + dy;
        const rawBottom = start.y + rawH;
        let bestH: { delta: number; pos: number } | null = null;
        for (const target of hTargets) {
          const delta = target.pos - rawBottom;
          if (Math.abs(delta) <= threshold && (!bestH || Math.abs(delta) < Math.abs(bestH.delta))) {
            bestH = { delta, pos: target.pos };
          }
        }
        const h = Math.max(minH, rawH + (bestH?.delta ?? 0));
        lastSize = { w: (contentWidth * w) / 100, h };
        const right = start.x + (w / 100) * contentWidth;
        const bottom = start.y + h;
        const vertical = [...staticV];
        if (bestV && Math.abs(right - bestV.pos) <= 0.75) vertical.push(bestV.pos);
        const horizontal = [...staticH];
        if (bestH && Math.abs(bottom - bestH.pos) <= 0.75) horizontal.push(bestH.pos);
        setAlignGuides([
          ...Array.from(new Set(vertical)).slice(0, 2).map((pos) => ({ orientation: "v" as const, pos })),
          ...Array.from(new Set(horizontal)).slice(0, 2).map((pos) => ({ orientation: "h" as const, pos })),
        ]);
        patchPage(
          page.id,
          (p) => ({
            ...p,
            blocks: p.blocks.map((b) =>
              b.id === block.id && b.frame ? { ...b, frame: clampFrame({ ...b.frame, w, h }) } : b,
            ),
          }),
          false,
        );
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (guideTimerRef.current) window.clearTimeout(guideTimerRef.current);
        const componentGuides = exactComponentGuides(
          { x: start.x, y: start.y, w: lastSize.w, h: lastSize.h },
          siblings,
        );
        if (componentGuides.length) {
          setAlignGuides(componentGuides);
          guideBlockRef.current = block.id;
        } else {
          guideBlockRef.current = null;
          guideTimerRef.current = window.setTimeout(() => {
            setAlignGuides([]);
            guideTimerRef.current = null;
          }, 700);
        }
        setStatus("已调整尺寸");
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [page, patchPage, pushLayoutHistory, zoom],
  );

  const addBlock = useCallback(
    (type: BlockKind, index?: number) => {
      const block = makeBlock(type);
      if (pageHasFreeLayout(page)) {
        const bottom = page.blocks.reduce((max, b) => {
          if (!b.frame) return max;
          return Math.max(max, b.frame.y + b.frame.h);
        }, 0);
        block.frame = {
          x: 0,
          y: bottom + (page.blocks.length ? page.gap : 0),
          w: 100,
          h: blockDefaultHeight(block),
        };
      }
      const at = index === undefined ? page.blocks.length : Math.max(0, Math.min(page.blocks.length, index));
      patchPage(page.id, (p) => {
        const blocks = [...p.blocks];
        blocks.splice(at, 0, block);
        return { ...p, blocks };
      });
      setSelectedId(block.id);
      setStatus("已添加 " + BLOCK_DEFS[type].label);
    },
    [page, patchPage],
  );

  const moveBlock = useCallback(
    (from: number, to: number) => {
      if (from < 0 || from >= page.blocks.length) return;
      const target = Math.max(0, Math.min(page.blocks.length - 1, from < to ? to - 1 : to));
      if (from === target) return;
      patchPage(page.id, (p) => {
        const blocks = [...p.blocks];
        const [item] = blocks.splice(from, 1);
        blocks.splice(target, 0, item);
        return { ...p, blocks };
      });
    },
    [page, patchPage],
  );

  const duplicateBlock = useCallback(
    (block: PrototypeBlock) => {
      const copy: PrototypeBlock = {
        id: uid(block.type),
        type: block.type,
        props: clone(block.props),
        ...(block.frame
          ? { frame: clampFrame({ ...block.frame, x: block.frame.x + 14, y: block.frame.y + 14 }) }
          : {}),
      };
      const index = page.blocks.findIndex((b) => b.id === block.id);
      patchPage(page.id, (p) => {
        const blocks = [...p.blocks];
        blocks.splice(index + 1, 0, copy);
        return { ...p, blocks };
      });
      setSelectedId(copy.id);
    },
    [page, patchPage],
  );

  const removeBlock = useCallback(
    (blockId: string) => {
      patchPage(page.id, (p) => ({ ...p, blocks: p.blocks.filter((b) => b.id !== blockId) }));
      if (selectedId === blockId) setSelectedId(null);
    },
    [page?.id, selectedId, patchPage],
  );

  const selectPage = useCallback(
    (id: string) => {
      setActivePageId(id);
      setSelectedId(null);
      if (preview) setPreviewPageId(id);
    },
    [preview],
  );

  const addPage = useCallback(() => {
    const current = docRef.current.pages.find((p) => p.id === activePageId);
    const fallbackWidth = device === "phone" ? 375 : device === "tablet" ? 768 : 1280;
    const fallbackHeight = device === "phone" ? 812 : device === "tablet" ? 1024 : 800;
    const nextPage = makePage(
      "页面 " + (docRef.current.pages.length + 1),
      true,
      current?.width ?? fallbackWidth,
      current?.height ?? fallbackHeight,
    );
    commit({ ...docRef.current, pages: [...docRef.current.pages, nextPage] });
    setActivePageId(nextPage.id);
    setSelectedId(null);
    setLeftTab("library");
    setStatus("已新增页面");
  }, [activePageId, commit, device]);

  const duplicatePage = useCallback(() => {
    const src = docRef.current.pages.find((p) => p.id === activePageId);
    if (!src) return;
    const copy: PrototypePage = {
      ...clone(src),
      id: uid("page"),
      name: src.name + " 副本",
      blocks: src.blocks.map((b) => ({ ...clone(b), id: uid(b.type) })),
    };
    const index = docRef.current.pages.findIndex((p) => p.id === src.id);
    const pages = [...docRef.current.pages];
    pages.splice(index + 1, 0, copy);
    commit({ ...docRef.current, pages });
    setActivePageId(copy.id);
    setPreviewPageId(copy.id);
    setSelectedId(null);
    setStatus("已复制页面");
  }, [activePageId, commit]);

  const deletePage = useCallback(() => {
    if (docRef.current.pages.length <= 1) return;
    const pages = docRef.current.pages.filter((p) => p.id !== activePageId);
    commit({ ...docRef.current, pages });
    setActivePageId(pages[0].id);
    setPreviewPageId(pages[0].id);
    setSelectedId(null);
    setStatus("已删除页面");
  }, [activePageId, commit]);

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current = [...redoRef.current, clone(docRef.current)];
    docRef.current = prev;
    setDoc(prev);
    lastHistoryModeRef.current = null;
    markDirty();
    setStatus("已撤销");
    setHistoryTick((v) => v + 1);
  }, [markDirty]);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current = [...undoRef.current, clone(docRef.current)];
    docRef.current = next;
    setDoc(next);
    lastHistoryModeRef.current = null;
    markDirty();
    setStatus("已重做");
    setHistoryTick((v) => v + 1);
  }, [markDirty]);

  const save = useCallback(async () => {
    setSaving(true);
    setStatus("保存中…");
    try {
      await savePrototypeDoc(slug, docRef.current);
      savedDocRef.current = clone(docRef.current);
      lastHistoryModeRef.current = null;
      dirtyRef.current = false;
      setDirty(false);
      setStatus("已保存");
      onSaved?.(clone(docRef.current));
    } catch (e) {
      setStatus("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  }, [onSaved, slug]);

  const exportHtml = useCallback(() => {
    const html = buildStandaloneHtml(docRef.current);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      (docRef.current.title || "小逻原型").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60) + ".html";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("已导出 HTML");
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const typing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean((e.target as HTMLElement | null)?.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
        return;
      }
      if (typing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === "Escape") {
        setSelectedId(null);
        setPreview(false);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedId) {
          e.preventDefault();
          removeBlock(selectedId);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, removeBlock, save, selectedId, undo]);

  const dropIndexAt = useCallback((clientY: number) => {
    const nodes = frameRef.current?.querySelectorAll<HTMLElement>("[data-block-index]");
    if (!nodes || !nodes.length) return 0;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const rect = node.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        return Number(node.dataset.blockIndex ?? i);
      }
    }
    return nodes.length;
  }, []);

  const onCanvasDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = dragRef.current?.kind === "move" ? "move" : "copy";
      setDropIndex(dropIndexAt(e.clientY));
    },
    [dropIndexAt],
  );

  const onCanvasDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      // 用落点实时算一次，不依赖 dragover 的异步 state，避免快速松手时落到末尾
      const at = dropIndexAt(e.clientY);
      const moveId = e.dataTransfer.getData(BLOCK_MOVE_MIME);
      const addType = e.dataTransfer.getData(BLOCK_MIME) as BlockKind;
      if (moveId) {
        const from = page.blocks.findIndex((b) => b.id === moveId);
        if (from >= 0) moveBlock(from, at);
      } else if (BLOCK_KINDS.includes(addType)) {
        addBlock(addType, at);
      }
      setDropIndex(null);
      dragRef.current = null;
    },
    [addBlock, dropIndexAt, moveBlock, page],
  );

  const startComponentDrag = useCallback(
    (type: BlockKind) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      pointerDraggedRef.current = false;
      pointerDragRef.current = { type, x: e.clientX, y: e.clientY, active: false };
      const prevUserSelect = document.body.style.userSelect;
      const move = (ev: PointerEvent) => {
        const st = pointerDragRef.current;
        if (!st) return;
        if (!st.active && Math.hypot(ev.clientX - st.x, ev.clientY - st.y) >= 6) {
          st.active = true;
          pointerDraggedRef.current = true;
          document.body.style.userSelect = "none";
        }
        if (!st.active) return;
        ev.preventDefault();
        setDragGhost({ type: st.type, x: ev.clientX, y: ev.clientY });
        const fr = frameRef.current?.getBoundingClientRect();
        const inside =
          !!fr && ev.clientX >= fr.left && ev.clientX <= fr.right && ev.clientY >= fr.top && ev.clientY <= fr.bottom;
        setDropIndex(inside ? dropIndexAt(ev.clientY) : null);
      };
      const finish = (ev: PointerEvent) => {
        const st = pointerDragRef.current;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        pointerDragRef.current = null;
        document.body.style.userSelect = prevUserSelect;
        setDragGhost(null);
        if (st?.active) {
          const fr = frameRef.current?.getBoundingClientRect();
          const inside =
            !!fr && ev.clientX >= fr.left && ev.clientX <= fr.right && ev.clientY >= fr.top && ev.clientY <= fr.bottom;
          if (inside) addBlock(st.type, dropIndexAt(ev.clientY));
          setDropIndex(null);
        }
        // pointerup 之后浏览器还会补一个 click，用它做节流，避免拖拽和点击重复添加
        setTimeout(() => {
          pointerDraggedRef.current = false;
        }, 0);
      };
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [addBlock, dropIndexAt],
  );

  const selectBlock = useCallback((block: PrototypeBlock) => {
    setSelectedId(block.id);
    setPreview(false);
  }, []);

  const deviceWidth = device === "phone" ? 375 : device === "tablet" ? 768 : 1280;
  const deviceHeight = device === "phone" ? 812 : device === "tablet" ? 1024 : 800;
  const stageWidth = page.width ?? deviceWidth;
  const frameMinHeight = page.height ?? deviceHeight;
  const previewWidth = previewPage.width ?? deviceWidth;
  const previewHeight = previewPage.height ?? deviceHeight;
  const canUndo = undoRef.current.length > 0;
  const canRedo = redoRef.current.length > 0;
  void historyTick;

  const devices = [
    { id: "phone" as const, label: "手机", icon: <Smartphone size={14} />, width: 375, height: 812 },
    { id: "tablet" as const, label: "平板", icon: <Tablet size={14} />, width: 768, height: 1024 },
    { id: "desktop" as const, label: "桌面", icon: <Monitor size={14} />, width: 1280, height: 800 },
  ];

  const shell = (
    <div
      ref={rootRef}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onDragStart={(e) => e.stopPropagation()}
      onDragOver={(e) => e.stopPropagation()}
      onDrop={(e) => e.stopPropagation()}
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        background: "#f5f6f8",
        flex: 1,
      }}
    >
      {/* 顶部主栏 */}
      <div
        style={{
          minHeight: 48,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 11px",
          flexWrap: "wrap",
          borderBottom: "1px solid #e9e9f0",
          background: "#fff",
        }}
      >
        {onNewProject ? (
          <button
            type="button"
            onClick={() => {
              if (dirtyRef.current && !window.confirm("当前原型有未保存的修改，确定新建？")) return;
              onNewProject();
            }}
            style={{
              height: 28,
              padding: "0 12px",
              border: "1px solid #733ee4",
              borderRadius: 999,
              background: "#733ee4",
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Plus size={12} /> 新建原型
          </button>
        ) : (
          <span
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              background: "linear-gradient(135deg,#733ee4,#9061f0)",
              color: "#fff",
              flexShrink: 0,
            }}
          >
            <Sparkles size={14} />
          </span>
        )}
        {projects.length ? (
          <select
            value={slug}
            aria-label="选择原型项目"
            onChange={(e) => {
              const next = e.target.value;
              if (next === slug) return;
              if (dirtyRef.current && !window.confirm("当前原型有未保存的修改，确定切换？")) {
                e.target.value = slug;
                return;
              }
              onSelectProject?.(next);
            }}
            style={{
              height: 28,
              maxWidth: 170,
              padding: "0 10px",
              border: "1px solid #d9dce3",
              borderRadius: 999,
              background: "#fff",
              color: "#374151",
              fontSize: 12,
              outline: "none",
              cursor: "pointer",
            }}
            title="切换原型项目"
          >
            {projects.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </select>
        ) : null}
        <span style={{ flex: 1, minWidth: 6 }} />
        <div style={{ display: "flex", gap: 2, padding: 2, border: "1px solid #e7e7ef", borderRadius: 8 }}>
          {devices.map((d) => (
            <IconButton
              key={d.id}
              title={"预览尺寸 · " + d.width + " × " + d.height}
              active={page.width !== undefined ? page.width === d.width && (page.height ?? frameMinHeight) === d.height : device === d.id}
              onClick={() => {
                setDevice(d.id);
                patchPage(page.id, (p) => ({ ...p, width: d.width, height: d.height }), "group");
              }}
            >
              {d.icon}
            </IconButton>
          ))}
        </div>
        <IconButton title="撤销" onClick={undo} disabled={!canUndo}>
          <Undo2 size={14} />
        </IconButton>
        <IconButton title="重做" onClick={redo} disabled={!canRedo}>
          <Redo2 size={14} />
        </IconButton>
        <button
          type="button"
          style={{ ...toolButtonStyle, ...(preview ? { background: "#f0ecfc", borderColor: "#ded2fa", color: "#733ee4" } : {}) }}
          onClick={() => {
            if (!preview) setPreviewPageId(page.id);
            else setPreviewPageId(null);
            setPreview((v) => !v);
            setSelectedId(null);
          }}
        >
          {preview ? <EyeOff size={13} /> : <Eye size={13} />}
          {preview ? "退出预览" : "预览"}
        </button>
        <button type="button" onClick={exportHtml} style={toolButtonStyle} title="导出为独立 HTML 文件">
          <Download size={13} />
          导出
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          style={{
            ...toolButtonStyle,
            background: "#733ee4",
            borderColor: "#733ee4",
            color: "#fff",
            opacity: saving ? 0.7 : 1,
          }}
        >
          <Save size={13} />
          {saving ? "保存中" : "保存"}
        </button>
      </div>

      {/* 页面栏 */}
      <div
        style={{
          height: 38,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 5,
          padding: "0 11px",
          borderBottom: "1px solid #eef0f4",
          background: "#fcfcfe",
          overflowX: "auto",
        }}
      >
        {doc.pages.map((p) => {
          const active = p.id === (preview ? previewPage?.id : page.id);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPage(p.id)}
              style={{
                height: 26,
                padding: "0 10px",
                borderRadius: 7,
                border: "1px solid",
                borderColor: active ? "#ded2fa" : "#e7e7ef",
                background: active ? "#f0ecfc" : "#fff",
                color: active ? "#733ee4" : "#4e4c5c",
                fontSize: 12,
                fontWeight: active ? 600 : 400,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {p.name}
            </button>
          );
        })}
        <button type="button" style={{ ...toolButtonStyle, height: 26, borderStyle: "dashed", color: "#726f80" }} onClick={addPage}>
          <Plus size={12} /> 页面
        </button>
        <span style={{ flex: 1 }} />
        <span
          style={{
            fontSize: 11,
            color: dirty ? "#b45309" : "#a2a0ae",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: 160,
          }}
        >
          {status}
        </span>
        <select
          aria-label="画布缩放"
          value={String(zoom)}
          onChange={(e) => setZoom(Number(e.target.value))}
          style={{
            height: 24,
            border: "1px solid #e7e7ef",
            borderRadius: 6,
            background: "#fff",
            color: "#4e4c5c",
            fontSize: 11,
            padding: "0 2px",
          }}
          title="画布缩放"
        >
          {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((z) => (
            <option key={z} value={String(z)}>
              {Math.round(z * 100)}%
            </option>
          ))}
        </select>
        {!preview ? (
          <>
            <IconButton
              title={showLeft ? "收起组件栏" : "展开组件栏"}
              onClick={() => setShowLeft((v) => !v)}
              active={!showLeft}
            >
              {showLeft ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
            </IconButton>
            <IconButton
              title={showRight ? "收起属性栏" : "展开属性栏"}
              onClick={() => setShowRight((v) => !v)}
              active={!showRight}
            >
              {showRight ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
            </IconButton>
          </>
        ) : null}
        {!preview ? (
          <IconButton
            title="页面设置"
            active={!selected}
            onClick={() => setSelectedId(null)}
          >
            <Settings2 size={14} />
          </IconButton>
        ) : null}
      </div>

      {/* 主体 */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
        {!preview && showLeft && (
          <aside
            style={{
              width: 158,
              flexShrink: 0,
              borderRight: "1px solid #e9e9f0",
              background: "#fff",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <div style={{ display: "flex", gap: 3, padding: "8px 8px 6px", borderBottom: "1px solid #eef0f4" }}>
              {[
                { id: "library" as const, label: "组件", icon: <Blocks size={12} /> },
                { id: "outline" as const, label: "大纲", icon: <Layers size={12} /> },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setLeftTab(t.id)}
                  style={{
                    flex: 1,
                    height: 26,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                    border: 0,
                    borderRadius: 6,
                    background: leftTab === t.id ? "#f0ecfc" : "transparent",
                    color: leftTab === t.id ? "#733ee4" : "#6b6979",
                    fontSize: 11,
                    fontWeight: leftTab === t.id ? 600 : 400,
                    cursor: "pointer",
                  }}
                >
                  {t.icon}
                  {t.label}
                </button>
              ))}
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: "7px 7px 16px" }}>
              {leftTab === "library" ? (
                <>
                  <div style={{ fontSize: 10, color: "#a2a0ae", lineHeight: 1.5, padding: "0 3px 7px" }}>
                    拖进画布，或点一下追加到当前页
                  </div>
                  {["基础", "内容", "布局"].map((group) => {
                    const types = BLOCK_KINDS.filter((t) => BLOCK_DEFS[t].group === group);
                    if (!types.length) return null;
                    return (
                      <div key={group} style={{ marginBottom: 7 }}>
                        <div style={{ fontSize: 10, fontWeight: 600, color: "#9694a4", padding: "3px 4px 5px" }}>{group}</div>
                        {types.map((type) => {
                          const def = BLOCK_DEFS[type];
                          return (
                            <div
                              key={type}
                              onPointerDown={startComponentDrag(type)}
                              onClick={() => {
                                if (pointerDraggedRef.current) return;
                                addBlock(type);
                              }}
                              title={def.hint}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 7,
                                height: 34,
                                padding: "0 8px",
                                marginBottom: 5,
                                border: "1px solid #e8ebf1",
                                borderRadius: 8,
                                background: "#fcfcfe",
                                color: "#3a3848",
                                cursor: "grab",
                                userSelect: "none",
                                touchAction: "none",
                              }}
                            >
                              <span
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 6,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  background: "#f0ecfc",
                                  color: "#733ee4",
                                  flexShrink: 0,
                                }}
                              >
                                {def.icon}
                              </span>
                              <span style={{ fontSize: 11, fontWeight: 600, flex: 1 }}>{def.label}</span>
                              <GripVertical size={11} color="#d9d8e2" />
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </>
              ) : (
                <>
                  <div style={{ fontSize: 10, color: "#a2a0ae", lineHeight: 1.5, padding: "0 3px 7px" }}>
                    {page.blocks.length} 个组件 · 拖动可排序
                  </div>
                  {page.blocks.map((block, index) => (
                    <div
                      key={block.id}
                      draggable
                      onDragStart={(e) => {
                        dragRef.current = { kind: "move", id: block.id };
                        e.dataTransfer.setData(BLOCK_MOVE_MIME, block.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        dragRef.current = null;
                        setDropIndex(null);
                      }}
                      onClick={() => selectBlock(block)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        minHeight: 31,
                        padding: "5px 6px",
                        marginBottom: 3,
                        borderRadius: 7,
                        border: "1px solid",
                        borderColor: selectedId === block.id ? "#ded2fa" : "transparent",
                        background: selectedId === block.id ? "#f0ecfc" : "transparent",
                        cursor: "grab",
                      }}
                    >
                      <span style={{ color: selectedId === block.id ? "#733ee4" : "#9694a4", display: "inline-flex" }}>
                        {BLOCK_DEFS[block.type].icon}
                      </span>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 11,
                          color: selectedId === block.id ? "#4a268f" : "#4e4c5c",
                          fontWeight: selectedId === block.id ? 600 : 400,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {BLOCK_DEFS[block.type].summary(block.props)}
                      </span>
                      <span style={{ fontSize: 9, color: "#d9d8e2" }}>{index + 1}</span>
                    </div>
                  ))}
                  {!page.blocks.length ? (
                    <div style={{ fontSize: 11, color: "#a2a0ae", lineHeight: 1.7, padding: "8px 4px" }}>
                      还没有组件，去「组件」里拖一个进来。
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </aside>
        )}

        {/* 画布 / 预览 */}
        {preview ? (
          <div style={{ flex: 1, minWidth: 0, overflow: "auto", background: "#e9edf3", padding: 22 }}>
            <div
              style={{
                width: previewWidth,
                margin: "0 auto",
                background: previewPage.background,
                borderRadius: device === "desktop" ? 14 : 22,
                boxShadow: "0 16px 44px rgba(15,23,42,0.14)",
                padding: previewPage.padding,
                display: pageHasFreeLayout(previewPage) ? "block" : "flex",
                flexDirection: "column",
                gap: pageHasFreeLayout(previewPage) ? undefined : previewPage.gap,
                minHeight: pageHasFreeLayout(previewPage) ? undefined : previewHeight,
                zoom,
              }}
            >
              <div
                style={
                  pageHasFreeLayout(previewPage)
                    ? {
                        position: "relative",
                        width: "100%",
                        height: Math.max(320, previewHeight - previewPage.padding * 2, pageFreeHeight(previewPage) + 20),
                      }
                    : { display: "flex", flexDirection: "column", gap: previewPage.gap, flex: 1, minHeight: previewHeight }
                }
              >
                {previewPage.blocks.map((block) => (
                  <div
                    key={block.id}
                    style={
                      block.frame
                        ? {
                            position: "absolute",
                            left: block.frame.x,
                            top: block.frame.y,
                            width: block.frame.w + "%",
                            height: block.frame.h,
                          }
                        : { position: "relative", width: "100%" }
                    }
                  >
                    <div style={{ width: "100%", height: block.frame ? "100%" : undefined, overflow: block.frame ? "hidden" : undefined, borderRadius: 6 }}>
                      {renderBlockContent(block, {
                        fill: Boolean(block.frame),
                        onNavigate: (pageId) => {
                          if (doc.pages.some((p) => p.id === pageId)) setPreviewPageId(pageId);
                        },
                      })}
                    </div>
                  </div>
                ))}
              </div>
              {!previewPage.blocks.length ? (
                <div style={{ color: "#a2a0ae", fontSize: 13, textAlign: "center", marginTop: 80 }}>这一页还没有内容</div>
              ) : null}
            </div>
          </div>
        ) : (
          <div
            data-canvas-scroll
            style={{ flex: 1, minWidth: 0, overflow: "auto", background: "#e9edf3", padding: "20px 20px 40px" }}
            onDragOver={onCanvasDragOver}
            onDrop={onCanvasDrop}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropIndex(null);
            }}
            onClick={() => setSelectedId(null)}
          >
            <div
              ref={frameRef}
              style={{
                width: stageWidth,
                margin: "0 auto",
                minHeight: freeLayout ? undefined : frameMinHeight,
                background: page.background,
                borderRadius: device === "desktop" ? 14 : 22,
                boxShadow: "0 16px 44px rgba(15,23,42,0.12)",
                padding: page.padding,
                display: freeLayout ? "block" : "flex",
                flexDirection: "column",
                gap: freeLayout ? undefined : page.gap,
                position: "relative",
                zoom,
              }}
            >
              <div
                ref={canvasSurfaceRef}
                style={
                  freeLayout
                    ? {
                        position: "relative",
                        width: "100%",
                        height: Math.max(320, frameMinHeight - page.padding * 2, pageFreeHeight(page) + 20),
                      }
                    : {
                        display: "flex",
                        flexDirection: "column",
                        gap: page.gap,
                        flex: 1,
                        minHeight: frameMinHeight,
                      }
                }
              >
                {page.blocks.map((block, index) => {
                  const isSelected = block.id === selectedId;
                  const isHover = block.id === hoverId;
                  const frame = block.frame;
                  const freeFrame = freeLayout && frame ? frame : null;
                  const free = Boolean(freeFrame);
                  return (
                    <div
                      key={block.id}
                      style={
                        freeFrame
                          ? {
                              position: "absolute",
                              left: freeFrame.x,
                              top: freeFrame.y,
                              width: freeFrame.w + "%",
                              height: freeFrame.h,
                              zIndex: isSelected ? 30 : 1,
                            }
                          : { position: "relative", width: "100%" }
                      }
                    >
                      {dropIndex === index ? <DropLine /> : null}
                      <div
                        data-block-index={index}
                        data-block-id={block.id}
                        onMouseEnter={() => setHoverId(block.id)}
                        onMouseLeave={() => setHoverId((v) => (v === block.id ? null : v))}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectBlock(block);
                          // 有些宿主（工作台画布）会拦截 pointerdown 默认行为，导致
                          // contentEditable 点不进去；这里在状态更新后补一次聚焦。
                          const editable = (e.target as HTMLElement).closest<HTMLElement>('[contenteditable="true"]');
                          if (editable && document.activeElement !== editable) {
                            const x = e.clientX;
                            const y = e.clientY;
                            requestAnimationFrame(() => {
                              editable.focus();
                              const caret = document.caretRangeFromPoint?.(x, y);
                              if (caret && editable.contains(caret.startContainer)) {
                                const sel = window.getSelection();
                                sel?.removeAllRanges();
                                sel?.addRange(caret);
                              }
                            });
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          selectBlock(block);
                        }}
                        style={{
                          position: "relative",
                          width: "100%",
                          height: free ? "100%" : undefined,
                          borderRadius: 6,
                          outline: isSelected ? "2px solid #733ee4" : isHover ? "1px dashed #d9d8e2" : "none",
                          outlineOffset: isSelected ? 6 : 4,
                          cursor: "pointer",
                          minHeight: 6,
                        }}
                      >
                        <div
                          style={{
                            width: "100%",
                            height: free ? "100%" : undefined,
                            overflow: free ? "hidden" : undefined,
                            borderRadius: 6,
                          }}
                        >
                          {renderBlockContent(block, {
                            onProp: (key, value) => setBlockProp(block.id, key, value),
                            fill: Boolean(free),
                          })}
                        </div>
                        {isSelected && freeFrame ? (
                          <>
                            <div
                              title="拖动模块改变位置"
                              onPointerDown={(e) => startFrameDrag(e, block)}
                              style={{
                                position: "absolute",
                                left: 0,
                                top: -20,
                                height: 20,
                                padding: "0 7px",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                borderRadius: "6px 6px 0 0",
                                background: "#733ee4",
                                color: "#fff",
                                fontSize: 10,
                                fontWeight: 600,
                                cursor: "move",
                                userSelect: "none",
                                touchAction: "none",
                                zIndex: 31,
                              }}
                            >
                              <Move size={11} /> 拖动
                            </div>
                            <div
                              title="拖动改变宽高"
                              onPointerDown={(e) => startFrameResize(e, block)}
                              style={{
                                position: "absolute",
                                right: -6,
                                bottom: -6,
                                width: 13,
                                height: 13,
                                borderRadius: 3,
                                background: "#733ee4",
                                border: "2px solid #fff",
                                boxShadow: "0 2px 6px rgba(15,23,42,.24)",
                                cursor: "nwse-resize",
                                touchAction: "none",
                                zIndex: 32,
                              }}
                            />
                            <span
                              style={{
                                position: "absolute",
                                left: 0,
                                bottom: -18,
                                fontSize: 10,
                                color: "#726f80",
                                background: "#fff",
                                border: "1px solid #e9e9f0",
                                borderRadius: 4,
                                padding: "1px 4px",
                                whiteSpace: "nowrap",
                                pointerEvents: "none",
                              }}
                            >
                              {freeFrame.w}% · {freeFrame.h}px
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {dropIndex === page.blocks.length && page.blocks.length ? <DropLine /> : null}
                {!page.blocks.length ? (
                  <div
                    style={{
                      position: freeLayout ? "absolute" : "relative",
                      left: 0,
                      right: 0,
                      top: 0,
                      flex: 1,
                      minHeight: 260,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                      border: "1px dashed #d9d8e2",
                      borderRadius: 14,
                      background: "#fcfcfe",
                      color: "#9694a4",
                      fontSize: 12,
                      textAlign: "center",
                    }}
                  >
                    <Blocks size={22} />
                    <span>从左侧拖一个组件到这里</span>
                  </div>
                ) : null}
                {dropIndex !== null && page.blocks.length === 0 ? <DropLine /> : null}
                {freeLayout && alignGuides.length
                  ? alignGuides.map((guide) => (
                      <div
                        key={guide.orientation + "-" + guide.pos}
                        data-align-guide={guide.orientation}
                        style={{
                          position: "absolute",
                          zIndex: 80,
                          pointerEvents: "none",
                          ...(guide.orientation === "v"
                            ? { top: 0, bottom: 0, left: guide.pos, width: 1, background: "#733ee4", boxShadow: "0 0 0 1px rgba(79,70,229,0.12)" }
                            : { left: 0, right: 0, top: guide.pos, height: 1, background: "#733ee4", boxShadow: "0 0 0 1px rgba(79,70,229,0.12)" }),
                        }}
                      />
                    ))
                  : null}
              </div>
            </div>
          </div>
        )}

        {/* 右侧属性栏 */}
        {!preview && showRight && (
          <aside
            style={{
              width: 236,
              flexShrink: 0,
              borderLeft: "1px solid #e9e9f0",
              background: "#fff",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            {selected ? (
              <>
                <div style={{ padding: "10px 12px", borderBottom: "1px solid #eef0f4", display: "flex", alignItems: "center", gap: 7 }}>
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: 7,
                      background: "#f0ecfc",
                      color: "#733ee4",
                    }}
                  >
                    {BLOCK_DEFS[selected.type].icon}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#17161c" }}>{BLOCK_DEFS[selected.type].label}</div>
                    <div style={{ fontSize: 10, color: "#a2a0ae" }}>组件属性</div>
                  </div>
                  <IconButton title="复制组件" onClick={() => duplicateBlock(selected)}>
                    <Copy size={13} />
                  </IconButton>
                  <IconButton title="删除组件" onClick={() => removeBlock(selected.id)}>
                    <Trash2 size={13} />
                  </IconButton>
                </div>
                <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px 18px" }}>
                  {selectedFrame ? (
                    <div style={{ paddingBottom: 10, marginBottom: 10, borderBottom: "1px solid #eef0f4" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 7 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: "#374151" }}>位置与尺寸</span>
                        <span style={{ fontSize: 10, color: "#a2a0ae" }}>{selectedFrame.w}% · {selectedFrame.h}px</span>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
                        {[
                          { key: "x" as const, label: "X", unit: "px", min: 0, max: 4000 },
                          { key: "y" as const, label: "Y", unit: "px", min: 0, max: 8000 },
                          { key: "w" as const, label: "宽", unit: "%", min: 8, max: 100 },
                          { key: "h" as const, label: "高", unit: "px", min: selectedMinHeight, max: 4000 },
                        ].map((field) => (
                          <label key={field.key} style={{ display: "block" }}>
                            <span style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#726f80", marginBottom: 3 }}>
                              <span>{field.label}</span>
                              <span style={{ color: "#a2a0ae" }}>{field.unit}</span>
                            </span>
                            <input
                              type="number"
                              min={field.min}
                              max={field.max}
                              step={field.key === "w" ? 1 : 1}
                              value={Math.round(selectedFrame[field.key] * 10) / 10}
                              onChange={(e) =>
                                setBlockFrame(selected.id, {
                                  [field.key]: Number(e.target.value),
                                } as Partial<BlockFrame>)
                              }
                              style={{
                                width: "100%",
                                boxSizing: "border-box",
                                border: "1px solid #dfe3ea",
                                borderRadius: 6,
                                fontSize: 11,
                                padding: "5px 7px",
                                outline: "none",
                                background: "#fff",
                              }}
                            />
                          </label>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
                        <button
                          type="button"
                          style={{ ...toolButtonStyle, flex: 1, height: 25, justifyContent: "center", fontSize: 11 }}
                          onClick={() => setBlockFrame(selected.id, { x: 0, w: 100 })}
                          title="铺满画布可用宽度"
                        >
                          铺满宽度
                        </button>
                        <button
                          type="button"
                          style={{ ...toolButtonStyle, flex: 1, height: 25, justifyContent: "center", fontSize: 11 }}
                          onClick={() => arrangePage()}
                          title="所有模块按当前顺序纵向排开"
                        >
                          纵向整理
                        </button>
                      </div>
                      <div style={{ marginTop: 6, fontSize: 10, color: "#9694a4", lineHeight: 1.6 }}>
                        画布上拖动蓝色「拖动」条改位置；拖右下角蓝点改宽高。
                      </div>
                    </div>
                  ) : null}
                  {BLOCK_DEFS[selected.type].fields.map((field) => (
                    <FieldControl
                      key={field.key}
                      field={field}
                      block={selected}
                      pages={doc.pages}
                      onChange={(key, value, mode) => setBlockProp(selected.id, key, value, mode)}
                    />
                  ))}
                </div>
              </>
            ) : (
              <>
                <div style={{ padding: "10px 12px", borderBottom: "1px solid #eef0f4", display: "flex", alignItems: "center", gap: 7 }}>
                  <Settings2 size={15} color="#733ee4" />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#17161c" }}>页面设置</div>
                    <div style={{ fontSize: 10, color: "#a2a0ae" }}>当前：{page.name}</div>
                  </div>
                </div>
                <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px 18px" }}>
                  <label style={{ display: "block", marginBottom: 12 }}>
                    <span style={{ display: "block", fontSize: 11, fontWeight: 600, color: "#726f80", marginBottom: 5 }}>
                      页面名称
                    </span>
                    <input
                      value={page.name}
                      onChange={(e) =>
                        patchPage(page.id, (p) => ({ ...p, name: e.target.value }), "group")
                      }
                      style={{
                        width: "100%",
                        boxSizing: "border-box",
                        border: "1px solid #dfe3ea",
                        borderRadius: 7,
                        fontSize: 12,
                        padding: "7px 9px",
                        outline: "none",
                      }}
                    />
                  </label>
                  <label style={{ display: "block", marginBottom: 12 }}>
                    <span style={{ display: "block", fontSize: 11, fontWeight: 600, color: "#726f80", marginBottom: 5 }}>
                      页面背景
                    </span>
                    <span style={{ display: "flex", gap: 6 }}>
                      <input
                        type="color"
                        value={page.background}
                        onChange={(e) => patchPage(page.id, (p) => ({ ...p, background: e.target.value }), "group")}
                        style={{ width: 34, height: 31, padding: 2, border: "1px solid #dfe3ea", borderRadius: 7 }}
                      />
                      <input
                        value={page.background}
                        onChange={(e) => patchPage(page.id, (p) => ({ ...p, background: e.target.value }), "group")}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          border: "1px solid #dfe3ea",
                          borderRadius: 7,
                          fontSize: 12,
                          padding: "7px 9px",
                          outline: "none",
                        }}
                      />
                    </span>
                  </label>
                  <div style={{ display: "block", marginBottom: 12 }}>
                    <span style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#726f80", marginBottom: 5 }}>
                      <span style={{ fontWeight: 600 }}>页面尺寸</span>
                      <span>{stageWidth} × {frameMinHeight}px</span>
                    </span>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
                      {[
                        { key: "width" as const, label: "宽", value: stageWidth },
                        { key: "height" as const, label: "高", value: frameMinHeight },
                      ].map((f) => (
                        <label key={f.key} style={{ display: "block" }}>
                          <span style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#a2a0ae", marginBottom: 3 }}>
                            <span>{f.label}</span>
                            <span>px</span>
                          </span>
                          <input
                            type="number"
                            min={200}
                            max={4000}
                            step={1}
                            value={Math.round(f.value)}
                            onChange={(e) => {
                              if (!e.target.value) return;
                              const value = Math.max(200, Math.min(4000, Math.round(Number(e.target.value))));
                              patchPage(
                                page.id,
                                (p) => ({
                                  ...p,
                                  width: f.key === "width" ? value : p.width ?? stageWidth,
                                  height: f.key === "height" ? value : p.height ?? frameMinHeight,
                                }),
                                "group",
                              );
                            }}
                            style={{
                              width: "100%",
                              boxSizing: "border-box",
                              border: "1px solid #dfe3ea",
                              borderRadius: 6,
                              fontSize: 11,
                              padding: "5px 7px",
                              outline: "none",
                              background: "#fff",
                            }}
                          />
                        </label>
                      ))}
                    </div>
                    <div style={{ fontSize: 10, color: "#a2a0ae", marginTop: 5, lineHeight: 1.5 }}>
                      画布按这个标准尺寸显示，超出编辑区会出现滚动条。
                    </div>
                  </div>
                  {[
                    { key: "padding" as const, label: "页面内边距", min: 0, max: 80 },
                    { key: "gap" as const, label: "组件间距", min: 0, max: 60 },
                  ].map((f) => (
                    <label key={f.key} style={{ display: "block", marginBottom: 12 }}>
                      <span style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#726f80", marginBottom: 5 }}>
                        <span style={{ fontWeight: 600 }}>{f.label}</span>
                        <span>{page[f.key]}px</span>
                      </span>
                      <input
                        type="range"
                        min={f.min}
                        max={f.max}
                        value={page[f.key]}
                        onChange={(e) => patchPage(page.id, (p) => ({ ...p, [f.key]: Number(e.target.value) }), "group")}
                        style={{ width: "100%" }}
                      />
                    </label>
                  ))}
                  <div style={{ borderTop: "1px solid #eef0f4", margin: "14px 0 10px" }} />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" style={{ ...toolButtonStyle, flex: 1, justifyContent: "center" }} onClick={duplicatePage}>
                      <Copy size={12} /> 复制页面
                    </button>
                    <button
                      type="button"
                      disabled={doc.pages.length <= 1}
                      onClick={deletePage}
                      style={{
                        ...toolButtonStyle,
                        flex: 1,
                        justifyContent: "center",
                        color: doc.pages.length <= 1 ? "#a2a0ae" : "#dc2626",
                        opacity: doc.pages.length <= 1 ? 0.5 : 1,
                      }}
                    >
                      <Trash2 size={12} /> 删除页面
                    </button>
                  </div>
                  <div style={{ marginTop: 14, padding: 10, borderRadius: 8, background: "#fafafc", color: "#6b6979", fontSize: 10, lineHeight: 1.7 }}>
                    双击文字可直接改写；拖动组件左上角的手柄或在「大纲」里拖动，都能调整顺序。
                  </div>
                </div>
              </>
            )}
          </aside>
        )}
      </div>
      {actionRect && selected && !preview && typeof document !== "undefined"
        ? createPortal(
            <div
              style={{
                position: "fixed",
                top: actionRect.top,
                left: actionRect.left,
                zIndex: 1002,
                display: "flex",
                flexDirection: actionRect.vertical ? "column" : "row",
                width: actionRect.vertical ? 28 : undefined,
                alignItems: "center",
                gap: 1,
                padding: 2,
                background: "#fff",
                border: "1px solid #e7e7ef",
                borderRadius: 8,
                boxShadow: "0 8px 20px rgba(15,23,42,0.16)",
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <span
                draggable
                title="拖动排序"
                onDragStart={(e) => {
                  dragRef.current = { kind: "move", id: selected.id };
                  e.dataTransfer.setData(BLOCK_MOVE_MIME, selected.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => {
                  dragRef.current = null;
                  setDropIndex(null);
                }}
                style={{ display: "inline-flex", cursor: "grab", color: "#9694a4", padding: "0 4px" }}
              >
                <GripVertical size={12} />
              </span>
              <IconButton title="上移" onClick={() => moveBlock(selectedIndex, selectedIndex - 1)} disabled={selectedIndex <= 0}>
                <MoveUp size={12} />
              </IconButton>
              <IconButton
                title="下移"
                onClick={() => moveBlock(selectedIndex, selectedIndex + 2)}
                disabled={selectedIndex >= page.blocks.length - 1}
              >
                <MoveDown size={12} />
              </IconButton>
              <IconButton title="复制" onClick={() => duplicateBlock(selected)}>
                <Copy size={12} />
              </IconButton>
              <IconButton title="删除" onClick={() => removeBlock(selected.id)}>
                <Trash2 size={12} />
              </IconButton>
            </div>,
            document.body,
          )
        : null}
      {dragGhost && typeof document !== "undefined"
        ? createPortal(
            <div
              style={{
                position: "fixed",
                left: Math.min(window.innerWidth - 110, dragGhost.x + 12),
                top: Math.min(window.innerHeight - 38, dragGhost.y + 12),
                zIndex: 1003,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "7px 10px",
                borderRadius: 8,
                background: "#733ee4",
                color: "#fff",
                fontSize: 12,
                boxShadow: "0 8px 24px rgba(79,70,229,0.28)",
                pointerEvents: "none",
              }}
            >
              {BLOCK_DEFS[dragGhost.type].icon}
              {BLOCK_DEFS[dragGhost.type].label}
            </div>,
            document.body,
          )
        : null}
    </div>
  );

  return shell;
}

function DropLine() {
  return (
    <div
      style={{
        height: 3,
        margin: "-1px 0",
        borderRadius: 2,
        background: "#733ee4",
        boxShadow: "0 0 0 3px rgba(199,210,254,0.85)",
      }}
    />
  );
}

/* 兼容外部可能用到的预览导出 */
export function PrototypeStudioPreview({ doc, pageIndex = 0 }: { doc: PrototypeDoc; pageIndex?: number }) {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  if (!page) return null;
  const free = pageHasFreeLayout(page);
  return (
    <div
      style={{
        background: page.background,
        padding: page.padding,
        display: free ? "block" : "flex",
        flexDirection: "column",
        gap: free ? undefined : page.gap,
        minHeight: 400,
      }}
    >
      <div
        style={
          free
            ? { position: "relative", width: "100%", height: Math.max(320, pageFreeHeight(page) + 20) }
            : { display: "flex", flexDirection: "column", gap: page.gap, flex: 1 }
        }
      >
        {page.blocks.map((b) => (
          <div
            key={b.id}
            style={
              b.frame
                ? { position: "absolute", left: b.frame.x, top: b.frame.y, width: b.frame.w + "%", height: b.frame.h }
                : { position: "relative", width: "100%" }
            }
          >
            <div style={{ width: "100%", height: b.frame ? "100%" : undefined, overflow: b.frame ? "hidden" : undefined }}>
              {renderBlockContent(b, { fill: Boolean(b.frame) })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* 便于原型列表页读取/保存 */
export type { PrototypeDoc as VisualPrototypeDoc };
