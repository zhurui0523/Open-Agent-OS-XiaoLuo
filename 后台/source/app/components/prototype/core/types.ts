/**
 * 小逻原型工坊 · P0 核心数据模型（Scene Graph）
 *
 * 和旧版 block 列表的本质区别：
 *  - 一切都是节点，容器（frame/stack/grid/card）和原子（text/button）同构，可任意嵌套
 *  - 样式走 Token（style.color = "text" 而不是 #333），换肤即换 Token
 *  - 布局三模式：stack（默认）/ grid / absolute
 *  - 页面 = 一棵树，不再是一串并列 block
 */

export type SizeMode = "hug" | "fill" | "fixed";
export type BorderSide = "all" | "bottom" | "top" | "left" | "right" | "none";
export type ShadowLevel = "none" | "sm" | "md" | "lg";
export type LayoutMode = "stack" | "grid" | "absolute";
export type Breakpoint = "desktop" | "tablet" | "mobile";

/** 断点覆盖：只存与基准不同的部分 */
export interface BreakpointOverride {
  style?: NodeStyle;
  layout?: LayoutSpec;
  hidden?: boolean;
}

export interface NodeStyle {
  padding?: number;
  paddingX?: number;
  paddingY?: number;
  /** 单边内边距（拖拽手柄写入，优先级最高） */
  pt?: number;
  pr?: number;
  pb?: number;
  pl?: number;
  gap?: number;
  radius?: number;
  /** Token key（如 "surface"）或裸色值（"#fff"） */
  bg?: string;
  color?: string;
  borderColor?: string;
  borderWidth?: number;
  borderSide?: BorderSide;
  shadow?: ShadowLevel;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  align?: "left" | "center" | "right";
  widthMode?: SizeMode;
  width?: number;
  heightMode?: SizeMode;
  height?: number;
  opacity?: number;
  grow?: number;
}

export interface LayoutSpec {
  mode?: LayoutMode;
  direction?: "row" | "column";
  align?: "start" | "center" | "end" | "stretch";
  justify?: "start" | "center" | "end" | "between" | "around";
  columns?: number;
  colSpan?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface ProtoNode {
  id: string;
  type: string;
  name?: string;
  props: Record<string, any>;
  style?: NodeStyle;
  layout?: LayoutSpec;
  children?: ProtoNode[];
  hidden?: boolean;
  /** 平板 / 手机的覆盖值，不填则继承基准 */
  bp?: Partial<Record<Exclude<Breakpoint, "desktop">, BreakpointOverride>>;
}

export interface ProtoPage {
  id: string;
  name: string;
  width: number;
  height: number;
  root: ProtoNode;
}

export interface ProtoDoc {
  version: 3;
  title: string;
  theme: string;
  /** 自定义主色（可选），只覆盖主题里的 primary 系列 */
  accent?: string;
  pages: ProtoPage[];
  /** 母版库：实例节点只存 masterId，渲染时展开这里的内容 */
  masters?: Master[];
}

/** 母版：一份可被多处复用的子树 */
export interface Master {
  id: string;
  name: string;
  root: ProtoNode;
}

/** 旧版（v2）数据结构，仅用于迁移读取 */
export interface LegacyBlock {
  id: string;
  type: string;
  props?: Record<string, any>;
  frame?: { x: number; y: number; w: number; h: number };
}
export interface LegacyPage {
  id: string;
  name: string;
  background?: string;
  padding?: number;
  gap?: number;
  width?: number;
  height?: number;
  blocks?: LegacyBlock[];
}
export interface LegacyDoc {
  version: 2;
  title?: string;
  pages: LegacyPage[];
}
