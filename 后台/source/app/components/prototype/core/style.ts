import type { CSSProperties } from "react";
import type { ProtoNode } from "./types";

/** Token key → CSS 变量；裸色值原样返回 */
const COLOR_VAR: Record<string, string> = {
  bg: "--xl-bg",
  surface: "--xl-surface",
  surfaceAlt: "--xl-surface-alt",
  border: "--xl-border",
  borderStrong: "--xl-border-strong",
  text: "--xl-text",
  textMuted: "--xl-text-muted",
  primary: "--xl-primary",
  primaryText: "--xl-primary-text",
  primarySoft: "--xl-primary-soft",
  success: "--xl-success",
  warning: "--xl-warning",
  danger: "--xl-danger",
};

export function tokColor(v?: string): string | undefined {
  if (!v) return undefined;
  if (v.startsWith("#") || v.startsWith("rgb") || v.startsWith("var(")) return v;
  const name = COLOR_VAR[v];
  return name ? `var(${name})` : `var(--xl-${v}, ${v})`;
}

const ALIGN: Record<string, CSSProperties["alignItems"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
};
const JUSTIFY: Record<string, CSSProperties["justifyContent"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
};

export type Ring = "select" | "hover" | "drop" | "parent" | null;

export function ringCss(ring: Ring): CSSProperties {
  if (!ring) return {};
  if (ring === "select")
    return { outline: "2px solid #6366F1", outlineOffset: "2px" };
  if (ring === "parent")
    return { outline: "1px dashed #C4B5FD", outlineOffset: "2px" };
  if (ring === "hover")
    return { outline: "1px dashed #A5B4FC", outlineOffset: "2px" };
  return {
    outline: "2px dashed #22C55E",
    outlineOffset: "2px",
    backgroundColor: "rgba(34,197,94,.07)",
  };
}

function borderCss(node: ProtoNode): CSSProperties {
  const st = node.style ?? {};
  const w = st.borderWidth ?? 0;
  if (!w || st.borderSide === "none") return {};
  const color = tokColor(st.borderColor || "border");
  if (st.borderSide === "bottom") return { borderBottom: `${w}px solid ${color}` };
  if (st.borderSide === "top") return { borderTop: `${w}px solid ${color}` };
  if (st.borderSide === "left") return { borderLeft: `${w}px solid ${color}` };
  if (st.borderSide === "right") return { borderRight: `${w}px solid ${color}` };
  return { border: `${w}px solid ${color}` };
}

function shadowCss(level?: string): CSSProperties {
  if (!level || level === "none") return {};
  return { boxShadow: `var(--xl-shadow-${level})` };
}

/** 只在显式设置时才写 padding，避免覆盖组件自身的默认内边距 */
function paddingCss(node: ProtoNode): CSSProperties {
  const st = node.style ?? {};
  const css: CSSProperties = {};
  const val = (side?: number, axis?: number, base?: number) => side ?? axis ?? base;
  const top = val(st.pt, st.paddingY, st.padding);
  const bottom = val(st.pb, st.paddingY, st.padding);
  const left = val(st.pl, st.paddingX, st.padding);
  const right = val(st.pr, st.paddingX, st.padding);
  if (top != null) css.paddingTop = top;
  if (bottom != null) css.paddingBottom = bottom;
  if (left != null) css.paddingLeft = left;
  if (right != null) css.paddingRight = right;
  return css;
}

function fontCss(node: ProtoNode): CSSProperties {
  const st = node.style ?? {};
  const css: CSSProperties = {};
  if (st.fontSize != null) css.fontSize = st.fontSize;
  if (st.fontWeight != null) css.fontWeight = st.fontWeight;
  if (st.lineHeight != null) css.lineHeight = st.lineHeight;
  if (st.align) css.textAlign = st.align;
  const color = tokColor(st.color);
  if (color) css.color = color;
  return css;
}

function sizeCss(node: ProtoNode, vertical: boolean, parentDir?: "row" | "column"): CSSProperties {
  const st = node.style ?? {};
  const css: CSSProperties = {};
  const mode = vertical ? st.heightMode : st.widthMode;
  const value = vertical ? st.height : st.width;
  if (mode === "fixed") {
    if (vertical) css.height = value ?? 40;
    else css.width = value ?? 240;
  } else if (mode === "fill") {
    if (vertical) {
      // 纵向撑满：父容器是横排时用 100% 高度；否则用主轴 flexGrow（否则横排里会把宽度撑开）
      if (parentDir === "row") {
        css.height = "100%";
        css.minHeight = 0;
      } else {
        css.flexGrow = 1;
        css.flexBasis = "auto";
        css.minHeight = 0;
      }
    } else {
      // 横向撑满：父容器横排时抢剩余空间，纵排时就是 100% 宽
      if (parentDir === "row") {
        css.flexGrow = 1;
        css.flexBasis = "0%";
        css.minWidth = 0;
      } else {
        css.width = "100%";
        css.minWidth = 0;
      }
    }
  }
  return css;
}

/** 容器的子节点排布方向，供子节点计算「撑满」时使用 */
export function childAxis(node: ProtoNode): "row" | "column" | undefined {
  const l = node.layout ?? {};
  const mode = l.mode ?? "stack";
  if (mode !== "stack") return undefined;
  return l.direction === "row" ? "row" : "column";
}

/** 容器节点：display / 布局模式 / 内边距 / 是否绝对定位 */
export function containerStyle(node: ProtoNode, ring: Ring = null, parentDir?: "row" | "column"): CSSProperties {
  const st = node.style ?? {};
  const l = node.layout ?? {};
  const mode = l.mode ?? "stack";
  const css: CSSProperties = { boxSizing: "border-box", position: "relative" };

  if (mode === "absolute") {
    css.position = "absolute";
    css.left = l.x ?? 0;
    css.top = l.y ?? 0;
    if (l.w != null) css.width = l.w;
    if (l.h != null) css.height = l.h;
  } else if (mode === "grid") {
    const gap = st.gap ?? 0;
    css.display = "grid";
    css.gridTemplateColumns = `repeat(${l.columns ?? 12}, minmax(0, 1fr))`;
    css.columnGap = gap;
    css.rowGap = gap;
  } else {
    css.display = "flex";
    css.flexDirection = l.direction === "row" ? "row" : "column";
    css.gap = st.gap ?? 0;
    css.alignItems = ALIGN[l.align ?? "stretch"];
    css.justifyContent = JUSTIFY[l.justify ?? "start"];
  }

  Object.assign(css, paddingCss(node), borderCss(node), shadowCss(st.shadow), sizeCss(node, false, parentDir), sizeCss(node, true, parentDir));

  if (l.colSpan) css.gridColumn = `span ${l.colSpan}`;

  if (st.radius != null) css.borderRadius = `calc(${st.radius}px * var(--xl-radius-scale, 1))`;
  const bg = tokColor(st.bg);
  if (bg) {
    css.background = bg;
    if (st.bg === "surface") {
      css.backdropFilter = "var(--xl-card-blur, none)";
      css.WebkitBackdropFilter = "var(--xl-card-blur, none)";
    }
  }
  if (st.opacity != null) css.opacity = st.opacity;
  if (st.grow != null) css.flexGrow = st.grow;
  if (st.fontSize != null || st.color) Object.assign(css, fontCss(node));

  Object.assign(css, ringCss(ring));
  return css;
}

/** 原子节点：由组件自己画元素，这里只给通用样式 */
export function leafStyle(node: ProtoNode, ring: Ring = null, parentDir?: "row" | "column"): CSSProperties {
  const st = node.style ?? {};
  const l = node.layout ?? {};
  const css: CSSProperties = { boxSizing: "border-box" };

  if (l.mode === "absolute") {
    css.position = "absolute";
    css.left = l.x ?? 0;
    css.top = l.y ?? 0;
    if (l.w != null) css.width = l.w;
    if (l.h != null) css.height = l.h;
  }
  if (l.colSpan) css.gridColumn = `span ${l.colSpan}`;

  Object.assign(css, paddingCss(node), borderCss(node), shadowCss(st.shadow), fontCss(node), sizeCss(node, false, parentDir), sizeCss(node, true, parentDir));

  if (st.radius != null) css.borderRadius = `calc(${st.radius}px * var(--xl-radius-scale, 1))`;
  const bg = tokColor(st.bg);
  if (bg) css.background = bg;
  if (st.opacity != null) css.opacity = st.opacity;
  if (st.grow != null) css.flexGrow = st.grow;

  Object.assign(css, ringCss(ring));
  return css;
}
