import type { CSSProperties, ReactNode } from "react";
import type { ProtoNode, NodeStyle, LayoutSpec } from "./core/types";
import { leafStyle, tokColor } from "./core/style";
import { defaultImageSrc } from "./core/assets";

/**
 * 组件注册表：新增组件只需要在这里加一条定义，palette / 检视器 / 渲染 / 导出 全部自动生效。
 */

export type FieldKind = "text" | "textarea" | "number" | "select" | "bool" | "image";

export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
}

export interface RenderCtx {
  node: ProtoNode;
  props: Record<string, any>;
  style: CSSProperties;
  children?: ReactNode;
}

export interface Def {
  type: string;
  label: string;
  group: string;
  hint?: string;
  container?: boolean;
  icon?: string;
  defaults?: { props?: Record<string, any>; style?: NodeStyle; layout?: LayoutSpec };
  fields?: Field[];
  render?: (c: RenderCtx) => ReactNode;
}

const ICON_PATHS: Record<string, ReactNode> = {
  spark: <><path d="M12 3l2.2 6.3L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.7z" /></>,
  square: <><rect x="4" y="4" width="16" height="16" rx="2" /></>,
  rows: <><rect x="4" y="4" width="16" height="5" rx="1.5" /><rect x="4" y="13" width="16" height="7" rx="1.5" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1" /><rect x="13" y="4" width="7" height="7" rx="1" /><rect x="4" y="13" width="7" height="7" rx="1" /><rect x="13" y="13" width="7" height="7" rx="1" /></>,
  card: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 10h17" /></>,
  text: <><path d="M6 7h12M12 7v10M9 17h6" /></>,
  button: <><rect x="3.5" y="8" width="17" height="8" rx="4" /></>,
  input: <><rect x="3.5" y="8" width="17" height="8" rx="2" /><path d="M7 12h1.5" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M3.5 16l4.5-4.5 4 4 3-2.5 6 6" /><circle cx="9" cy="9" r="1.4" /></>,
  list: <><path d="M8 7h11M8 12h11M8 17h11" /><circle cx="4.5" cy="7" r="1" /><circle cx="4.5" cy="12" r="1" /><circle cx="4.5" cy="17" r="1" /></>,
  divider: <><path d="M3 12h18" /></>,
  spacer: <><path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" /></>,
  tag: <><path d="M3.5 12.5V5.5h7l9 9-7 7z" /><circle cx="7.5" cy="9.5" r="1.2" /></>,
  avatar: <><circle cx="12" cy="9" r="3.6" /><path d="M4.5 20c.8-4 3.9-5.6 7.5-5.6s6.7 1.6 7.5 5.6" /></>,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M4.8 20c.8-4 3.8-5.8 7.2-5.8s6.4 1.8 7.2 5.8" /></>,
  bell: <><path d="M6.5 16V10a5.5 5.5 0 0 1 11 0v6l1.8 2H4.7z" /><path d="M9.5 20a2.5 2.5 0 0 0 5 0" /></>,
  settings: <><circle cx="12" cy="12" r="3.2" /><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6.2 6.2l1.8 1.8M16 16l1.8 1.8M17.8 6.2L16 8M8 16l-1.8 1.8" /></>,
  search: <><circle cx="11" cy="11" r="5.6" /><path d="M15.4 15.4L20 20" /></>,
  chevron: <><path d="M9.5 5.5L16 12l-6.5 6.5" /></>,
  check: <><path d="M5 12.5l4.5 4.5L19 7" /></>,
  star: <><path d="M12 4l2.4 5.2 5.6.6-4.1 3.8 1.1 5.6L12 16.4 7 19.2 8.1 13.6 4 9.8l5.6-.6z" /></>,
  chart: <><path d="M4 19h16M7 15v4M11 10v9M15 12v7M19 6v13" /></>,
  home: <><path d="M4 11l8-6.6 8 6.6" /><path d="M6.5 10.5V19h11V10.5" /></>,
  play: <><path d="M8 5.5l11 6.5-11 6.5z" /></>,
  layers: <><path d="M12 3.5l8 4.2-8 4.2-8-4.2z" /><path d="M4 12l8 4.2 8-4.2" /><path d="M4 16.8L12 21l8-4.2" /></>,
  monitor: <><rect x="3.5" y="4.5" width="17" height="12" rx="2" /><path d="M8.5 20h7M12 16.5V20" /></>,
  code: <><path d="M9 6.5L3.8 12 9 17.5M15 6.5L20.2 12 15 17.5" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 9.5h17M8 3.5V6M16 3.5V6" /></>,
  clock: <><circle cx="12" cy="12" r="8.2" /><path d="M12 7.5V12l3 2" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  close: <><path d="M6 6l12 12M18 6L6 18" /></>,
  trash: <><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" /></>,
  filter: <><path d="M4 6h16M7 12h10M10 18h4" /></>,
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2" /><path d="M4 6.5l8 6 8-6" /></>,
  bellRing: <><path d="M6.5 16V10a5.5 5.5 0 0 1 11 0v6l1.8 2H4.7z" /><path d="M9.5 20a2.5 2.5 0 0 0 5 0M12 2.5v2" /></>,
  location: <><path d="M12 21s6.5-6.2 6.5-11a6.5 6.5 0 0 0-13 0c0 4.8 6.5 11 6.5 11z" /><circle cx="12" cy="10" r="2.4" /></>,
  link: <><path d="M9.5 14.5L14.5 9.5" /><path d="M7.5 17.5l-1 1a3.8 3.8 0 0 1-5.4-5.4l2.6-2.6a3.8 3.8 0 0 1 5.4 0" /><path d="M16.5 6.5l1-1a3.8 3.8 0 0 1 5.4 5.4l-2.6 2.6a3.8 3.8 0 0 1-5.4 0" /></>,
  video: <><rect x="3.5" y="6" width="12" height="12" rx="2" /><path d="M15.5 10l5-3v10l-5-3z" /></>,
  download: <><path d="M12 4v10M8 10l4 4 4-4M4.5 19.5h15" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.4-5.7" /><path d="M20 4v5h-5" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  eye: <><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6z" /><circle cx="12" cy="12" r="2.6" /></>,
  smile: <><circle cx="12" cy="12" r="8.2" /><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></>,
  chartLine: <><path d="M4 18l5-6 4 3 6-8" /><path d="M4 4v16h16" /></>,
  cart: <><path d="M4 5h2l2.2 10.5h9.6L20 8H7" /><circle cx="9.5" cy="19" r="1.4" /><circle cx="17" cy="19" r="1.4" /></>,
};

export function Ico({ name = "spark", size = 18, color = "currentColor" }: { name?: string; size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" style={{ display: "block", flex: "none" }}>
      {ICON_PATHS[name] ?? ICON_PATHS.spark}
    </svg>
  );
}

const tx = (text?: string, muted = false, size = 14): CSSProperties => ({
  fontSize: size,
  color: muted ? "var(--xl-text-muted)" : "var(--xl-text)",
});

/** 组合型控件（输入框/下拉等）外壳要自己承担「撑满/固定宽」的占位计算 */
function boxFlex(style?: NodeStyle): CSSProperties {
  const st = style ?? {};
  const css: CSSProperties = {};
  if (st.grow != null) {
    css.flexGrow = st.grow;
    css.flexBasis = st.grow ? "0%" : undefined;
    css.minWidth = 0;
  }
  if (st.widthMode === "fill") {
    css.width = "100%";
    css.minWidth = 0;
    css.flexGrow = 1;
    css.flexBasis = "0%";
  }
  if (st.widthMode === "fixed" && st.width != null) css.width = st.width;
  return css;
}

/* ------------------------------------------------------------------ 容器 */

export const REGISTRY: Record<string, Def> = {
  frame: {
    type: "frame",
    label: "画框 / 区块",
    group: "容器",
    container: true,
    icon: "square",
    hint: "最外层页面或分区块",
    defaults: { style: { padding: 24, gap: 16 }, layout: { mode: "stack", direction: "column" } },
    fields: [],
  },
  stack: {
    type: "stack",
    label: "横向 / 纵向堆叠",
    group: "容器",
    container: true,
    icon: "rows",
    hint: "一维排布，界面 80% 靠它",
    defaults: { style: { gap: 12 }, layout: { mode: "stack", direction: "row" } },
    fields: [],
  },
  grid: {
    type: "grid",
    label: "栅格容器",
    group: "容器",
    container: true,
    icon: "grid",
    hint: "12 栅格，子项可设跨列",
    defaults: { style: { gap: 16 }, layout: { mode: "grid", columns: 12 } },
    fields: [],
  },
  card: {
    type: "card",
    label: "卡片",
    group: "容器",
    container: true,
    icon: "card",
    hint: "带背景/描边/阴影的容器",
    defaults: {
      style: { bg: "surface", radius: 16, padding: 20, gap: 12, borderWidth: 1, borderColor: "border", shadow: "sm" },
      layout: { mode: "stack", direction: "column" },
    },
    fields: [],
  },
  navbar: {
    type: "navbar",
    label: "顶栏",
    group: "容器",
    container: true,
    icon: "rows",
    defaults: {
      style: { bg: "surface", paddingX: 20, paddingY: 14, gap: 16, borderWidth: 1, borderColor: "border", borderSide: "bottom" },
      layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
    },
    fields: [],
  },
  sidebar: {
    type: "sidebar",
    label: "侧栏",
    group: "容器",
    container: true,
    icon: "rows",
    hint: "左侧导航，纵向堆叠，撑满高度",
    defaults: {
      style: { widthMode: "fixed", width: 248, heightMode: "fill", bg: "surface", paddingX: 14, paddingY: 18, gap: 8, borderWidth: 1, borderColor: "border", borderSide: "right" },
      layout: { mode: "stack", direction: "column" },
    },
    fields: [],
  },
  modal: {
    type: "modal",
    label: "弹窗",
    group: "容器",
    container: true,
    icon: "card",
    hint: "绝对定位浮层，拖动可换位置",
    defaults: {
      style: { widthMode: "fixed", width: 460, bg: "surface", radius: 16, padding: 24, gap: 14, shadow: "lg", borderWidth: 1, borderColor: "border" },
      layout: { mode: "absolute", x: 410, y: 200 },
    },
    fields: [],
  },

  /* ---------------------------------------------------------------- 基础 */

  text: {
    type: "text",
    label: "文本",
    group: "基础",
    icon: "text",
    defaults: { props: { text: "在这里输入文本" }, style: { fontSize: 14, color: "text", lineHeight: 1.6 } },
    fields: [{ key: "text", label: "内容", kind: "textarea" }],
    render: (c) => <div style={{ ...c.style, whiteSpace: "pre-wrap" }}>{c.props.text ?? ""}</div>,
  },
  heading: {
    type: "heading",
    label: "标题",
    group: "基础",
    icon: "text",
    defaults: { props: { text: "页面标题" }, style: { fontSize: 32, fontWeight: 700, color: "text", lineHeight: 1.25 } },
    fields: [{ key: "text", label: "文字", kind: "text" }],
    render: (c) => <div style={{ ...c.style, whiteSpace: "pre-wrap" }}>{c.props.text ?? ""}</div>,
  },
  button: {
    type: "button",
    label: "按钮",
    group: "基础",
    icon: "button",
    defaults: { props: { label: "按钮", variant: "primary", size: "md", full: false } },
    fields: [
      { key: "label", label: "文字", kind: "text" },
      { key: "variant", label: "类型", kind: "select", options: [
        { value: "primary", label: "主按钮" },
        { value: "secondary", label: "次按钮" },
        { value: "ghost", label: "文字按钮" },
        { value: "danger", label: "危险" },
      ] },
      { key: "size", label: "尺寸", kind: "select", options: [
        { value: "sm", label: "小" },
        { value: "md", label: "中" },
        { value: "lg", label: "大" },
      ] },
      { key: "full", label: "占满宽度", kind: "bool" },
    ],
    render: (c) => {
      const v = c.props.variant ?? "primary";
      const size = c.props.size ?? "md";
      const pad = size === "sm" ? "6px 12px" : size === "lg" ? "12px 24px" : "9px 18px";
      const fs = size === "sm" ? 13 : size === "lg" ? 16 : 14;
      const skin: Record<string, CSSProperties> = {
        primary: { background: "var(--xl-primary)", color: "var(--xl-primary-text)", border: "1px solid transparent" },
        secondary: { background: "var(--xl-surface)", color: "var(--xl-text)", border: "1px solid var(--xl-border)" },
        ghost: { background: "transparent", color: "var(--xl-text-muted)", border: "1px solid transparent" },
        danger: { background: "var(--xl-danger)", color: "#fff", border: "1px solid transparent" },
      };
      return (
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: pad,
            fontSize: fs,
            fontWeight: 600,
            borderRadius: "var(--xl-btn-radius, var(--xl-r-md))",
            width: c.props.full ? "100%" : "auto",
            cursor: "pointer",
            ...skin[v],
            ...c.style,
          }}
        >
          {c.props.label ?? "按钮"}
        </div>
      );
    },
  },
  icon: {
    type: "icon",
    label: "图标",
    group: "基础",
    icon: "star",
    defaults: { props: { name: "spark", size: 20 }, style: { color: "textMuted" } },
    fields: [{ key: "name", label: "图标", kind: "select", options: Object.keys(ICON_PATHS).map((k) => ({ value: k, label: k })) }],
    render: (c) => <div style={{ ...c.style, display: "inline-flex", color: tokColor(c.node.style?.color) ?? "var(--xl-text)" }}><Ico name={c.props.name} size={c.props.size ?? 20} /></div>,
  },
  image: {
    type: "image",
    label: "图片",
    group: "基础",
    icon: "image",
    defaults: { props: { src: defaultImageSrc, alt: "", fit: "cover", caption: "" }, style: { heightMode: "fixed", height: 180, radius: 12 } },
    fields: [
      { key: "src", label: "图片", kind: "image" },
      { key: "caption", label: "占位说明", kind: "text" },
      { key: "fit", label: "填充方式", kind: "select", options: [
        { value: "cover", label: "裁剪铺满" },
        { value: "contain", label: "完整显示" },
      ] },
    ],
    render: (c) => {
      const src = c.props.src as string;
      const style: CSSProperties = {
        ...c.style,
        backgroundImage: src ? `url("${src}")` : undefined,
        backgroundSize: c.props.fit ?? "cover",
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
        backgroundColor: src ? "transparent" : "var(--xl-surface-alt)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--xl-text-muted)",
        fontSize: 12,
        border: src ? undefined : "1px dashed var(--xl-border-strong)",
      };
      return <div style={style}>{src ? null : c.props.caption || "图片占位"}</div>;
    },
  },
  divider: {
    type: "divider",
    label: "分割线",
    group: "基础",
    icon: "divider",
    defaults: { props: { thickness: 1 }, style: { bg: "border" } },
    fields: [{ key: "thickness", label: "粗细", kind: "number", min: 1, max: 8 }],
    render: (c) => <div style={{ ...c.style, width: "100%", height: c.props.thickness ?? 1, background: tokColor(c.node.style?.bg) ?? "var(--xl-border)", opacity: 0.9 }} />,
  },
  spacer: {
    type: "spacer",
    label: "间距",
    group: "基础",
    icon: "spacer",
    defaults: { style: { heightMode: "fixed", height: 24 } },
    fields: [],
    render: (c) => <div style={{ ...c.style, width: c.props.full ? "100%" : "auto" }} />,
  },

  /* ---------------------------------------------------------------- 控件 */

  input: {
    type: "input",
    label: "输入框",
    group: "控件",
    icon: "input",
    defaults: { props: { label: "", placeholder: "请输入", inputType: "text" }, style: { gap: 6 } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "placeholder", label: "占位符", kind: "text" },
      { key: "inputType", label: "类型", kind: "select", options: [
        { value: "text", label: "文本" },
        { value: "email", label: "邮箱" },
        { value: "password", label: "密码" },
        { value: "number", label: "数字" },
      ] },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, ...boxFlex(c.node.style) }}>
        {c.props.label ? <span style={{ fontSize: 13, color: "var(--xl-text-muted)" }}>{c.props.label}</span> : null}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            padding: "0 12px",
            fontSize: 14,
            color: "var(--xl-text-muted)",
            background: "var(--xl-surface)",
            border: "1px solid var(--xl-border)",
            borderRadius: "var(--xl-r-md)",
            ...c.style,
            height: 40,
          }}
        >
          {c.props.placeholder ?? "请输入"}
        </div>
      </div>
    ),
  },
  textarea: {
    type: "textarea",
    label: "多行输入",
    group: "控件",
    icon: "input",
    defaults: { props: { label: "", placeholder: "请输入内容" }, style: { gap: 6 } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "placeholder", label: "占位符", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, ...boxFlex(c.node.style) }}>
        {c.props.label ? <span style={{ fontSize: 13, color: "var(--xl-text-muted)" }}>{c.props.label}</span> : null}
        <div
          style={{
            minHeight: 96,
            padding: "10px 12px",
            fontSize: 14,
            color: "var(--xl-text-muted)",
            background: "var(--xl-surface)",
            border: "1px solid var(--xl-border)",
            borderRadius: "var(--xl-r-md)",
            ...c.style,
          }}
        >
          {c.props.placeholder}
        </div>
      </div>
    ),
  },
  select: {
    type: "select",
    label: "下拉选择",
    group: "控件",
    icon: "input",
    defaults: { props: { label: "", value: "请选择" }, style: { gap: 6 } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "value", label: "显示值", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, ...boxFlex(c.node.style) }}>
        {c.props.label ? <span style={{ fontSize: 13, color: "var(--xl-text-muted)" }}>{c.props.label}</span> : null}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 12px",
            fontSize: 14,
            background: "var(--xl-surface)",
            border: "1px solid var(--xl-border)",
            borderRadius: "var(--xl-r-md)",
            color: "var(--xl-text)",
            ...c.style,
            height: 40,
          }}
        >
          <span>{c.props.value}</span>
          <Ico name="chevron" size={14} color="var(--xl-text-muted)" />
        </div>
      </div>
    ),
  },
  switch: {
    type: "switch",
    label: "开关",
    group: "控件",
    icon: "check",
    defaults: { props: { label: "开启通知", on: true } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "on", label: "默认开启", kind: "bool" },
    ],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, ...c.style }}>
        <span style={{ fontSize: 14, color: "var(--xl-text)" }}>{c.props.label}</span>
        <div style={{ width: 44, height: 26, borderRadius: 999, background: c.props.on ? "var(--xl-primary)" : "var(--xl-border)", padding: 3, display: "flex", justifyContent: c.props.on ? "flex-end" : "flex-start" }}>
          <div style={{ width: 20, height: 20, borderRadius: 999, background: "#fff", boxShadow: "0 1px 3px rgba(0,0,0,.2)" }} />
        </div>
      </div>
    ),
  },
  checkbox: {
    type: "checkbox",
    label: "复选框",
    group: "控件",
    icon: "check",
    defaults: { props: { label: "同意条款", checked: true } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "checked", label: "默认勾选", kind: "bool" },
    ],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "center", gap: 8, ...c.style }}>
        <div style={{ width: 18, height: 18, borderRadius: 4, border: "1px solid var(--xl-border-strong)", background: c.props.checked ? "var(--xl-primary)" : "var(--xl-surface)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          {c.props.checked ? <Ico name="check" size={12} color="var(--xl-primary-text)" /> : null}
        </div>
        <span style={{ fontSize: 14, color: "var(--xl-text)" }}>{c.props.label}</span>
      </div>
    ),
  },

  /* ---------------------------------------------------------------- 数据 */

  tag: {
    type: "tag",
    label: "标签",
    group: "数据",
    icon: "tag",
    defaults: { props: { text: "标签", tone: "soft" }, style: { radius: 999 } },
    fields: [
      { key: "text", label: "文字", kind: "text" },
      { key: "tone", label: "样式", kind: "select", options: [
        { value: "soft", label: "浅底" },
        { value: "primary", label: "主色" },
        { value: "success", label: "成功" },
        { value: "warning", label: "警告" },
      ] },
    ],
    render: (c) => {
      const map: Record<string, CSSProperties> = {
        soft: { background: "var(--xl-surface-alt)", color: "var(--xl-text-muted)" },
        primary: { background: "var(--xl-primary-soft)", color: "var(--xl-primary)" },
        success: { background: "rgba(52,199,89,.14)", color: "var(--xl-success)" },
        warning: { background: "rgba(255,159,10,.16)", color: "var(--xl-warning)" },
      };
      return (
        <div style={{ display: "inline-flex", alignItems: "center", height: 24, padding: "0 10px", fontSize: 12, fontWeight: 500, borderRadius: "var(--xl-r-full)", ...map[c.props.tone ?? "soft"], ...c.style }}>
          {c.props.text}
        </div>
      );
    },
  },
  avatar: {
    type: "avatar",
    label: "头像",
    group: "数据",
    icon: "avatar",
    defaults: { props: { name: "小逻", size: 40 } },
    fields: [{ key: "name", label: "名字", kind: "text" }, { key: "size", label: "尺寸", kind: "number", min: 24, max: 96 }],
    render: (c) => {
      const s = c.props.size ?? 40;
      const initial = String(c.props.name ?? "小").slice(0, 1);
      return (
        <div style={{ ...c.style, width: s, height: s, borderRadius: 999, background: "linear-gradient(135deg,var(--xl-primary),var(--xl-primary-soft))", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: Math.round(s / 2.6), fontWeight: 600, flex: "none" }}>
          {initial}
        </div>
      );
    },
  },
  listRow: {
    type: "listRow",
    label: "列表项",
    group: "数据",
    icon: "list",
    defaults: {
      props: { title: "列表标题", subtitle: "副标题说明", active: false },
      style: { paddingY: 14, borderWidth: 1, borderColor: "border", borderSide: "bottom" },
    },
    fields: [
      { key: "title", label: "标题", kind: "text" },
      { key: "subtitle", label: "副标题", kind: "text" },
      { key: "active", label: "高亮", kind: "bool" },
    ],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", background: c.props.active ? "var(--xl-surface-alt)" : undefined, borderRadius: c.props.active ? 10 : undefined, ...c.style }}>
        <div style={{ width: 36, height: 36, borderRadius: 8, background: "var(--xl-surface-alt)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--xl-text-muted)", flex: "none" }}>
          <Ico name="settings" size={18} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 2, flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 14, color: "var(--xl-text)", fontWeight: 500 }}>{c.props.title}</span>
          <span style={{ fontSize: 12, color: "var(--xl-text-muted)" }}>{c.props.subtitle}</span>
        </div>
        <Ico name="chevron" size={16} color="var(--xl-text-muted)" />
      </div>
    ),
  },
  progress: {
    type: "progress",
    label: "进度条",
    group: "数据",
    icon: "chart",
    defaults: { props: { label: "项目进度", value: 62 } },
    fields: [
      { key: "label", label: "标签", kind: "text" },
      { key: "value", label: "百分比", kind: "number", min: 0, max: 100 },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", ...c.style }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
          <span style={{ color: "var(--xl-text)" }}>{c.props.label}</span>
          <span style={{ color: "var(--xl-text-muted)" }}>{c.props.value}%</span>
        </div>
        <div style={{ height: 8, borderRadius: 999, background: "var(--xl-surface-alt)", overflow: "hidden" }}>
          <div style={{ width: `${Math.max(0, Math.min(100, Number(c.props.value) || 0))}%`, height: "100%", background: "var(--xl-primary)", borderRadius: 999 }} />
        </div>
      </div>
    ),
  },
  stat: {
    type: "stat",
    label: "指标块",
    group: "数据",
    icon: "chart",
    defaults: { props: { label: "本周任务", value: "1,284", delta: "+12.4%" } },
    fields: [
      { key: "label", label: "指标名", kind: "text" },
      { key: "value", label: "数值", kind: "text" },
      { key: "delta", label: "变化", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 16, background: "var(--xl-surface)", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-lg)", ...c.style }}>
        <span style={{ fontSize: 12, color: "var(--xl-text-muted)" }}>{c.props.label}</span>
        <span style={{ fontSize: 26, fontWeight: 700, color: "var(--xl-text)", letterSpacing: "-0.02em" }}>{c.props.value}</span>
        <span style={{ fontSize: 12, color: "var(--xl-success)" }}>{c.props.delta}</span>
      </div>
    ),
  },
  tabs: {
    type: "tabs",
    label: "页签条",
    group: "数据",
    icon: "rows",
    defaults: { props: { items: "概览,成员,设置", active: 0 } },
    fields: [
      { key: "items", label: "页签（逗号分隔）", kind: "text" },
      { key: "active", label: "选中项序号", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const items = String(c.props.items ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      return (
        <div style={{ display: "flex", gap: 6, ...c.style }}>
          {items.map((it, i) => (
            <div key={i} style={{ padding: "7px 14px", borderRadius: "var(--xl-r-md)", fontSize: 14, fontWeight: 500, background: i === Number(c.props.active) ? "var(--xl-primary-soft)" : "transparent", color: i === Number(c.props.active) ? "var(--xl-primary)" : "var(--xl-text-muted)" }}>
              {it}
            </div>
          ))}
        </div>
      );
    },
  },
  table: {
    type: "table",
    label: "表格",
    group: "数据",
    icon: "grid",
    defaults: { props: { columns: "名称,负责人,状态", rows: "小逻原型,阿哲,进行中\n能力库,小雨,已上线" } },
    fields: [
      { key: "columns", label: "表头（逗号分隔）", kind: "text" },
      { key: "rows", label: "行（每行一条，逗号分隔）", kind: "textarea" },
    ],
    render: (c) => {
      const cols = String(c.props.columns ?? "").split(",").map((s) => s.trim());
      const rows = String(c.props.rows ?? "").split("\n").filter(Boolean).map((r) => r.split(",").map((s) => s.trim()));
      return (
        <div style={{ width: "100%", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-lg)", overflow: "hidden", background: "var(--xl-surface)", ...c.style }}>
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols.length}, minmax(0,1fr))`, background: "var(--xl-surface-alt)", padding: "10px 14px", gap: 8 }}>
            {cols.map((col, i) => (
              <span key={i} style={{ fontSize: 12, fontWeight: 600, color: "var(--xl-text-muted)" }}>{col}</span>
            ))}
          </div>
          {rows.map((r, ri) => (
            <div key={ri} style={{ display: "grid", gridTemplateColumns: `repeat(${cols.length}, minmax(0,1fr))`, padding: "11px 14px", gap: 8, borderTop: "1px solid var(--xl-border)" }}>
              {cols.map((_, ci) => (
                <span key={ci} style={{ fontSize: 13, color: "var(--xl-text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r[ci] ?? ""}</span>
              ))}
            </div>
          ))}
        </div>
      );
    },
  },
  chart: {
    type: "chart",
    label: "图表",
    group: "数据",
    icon: "chart",
    defaults: { props: { kind: "bar", data: "12,18,9,22,15,26", height: 160 } },
    fields: [
      { key: "kind", label: "类型", kind: "select", options: [
        { value: "bar", label: "柱状" },
        { value: "line", label: "折线" },
      ] },
      { key: "data", label: "数据（逗号分隔）", kind: "text" },
      { key: "height", label: "高度", kind: "number", min: 60, max: 400 },
    ],
    render: (c) => {
      const data = String(c.props.data ?? "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0);
      const max = Math.max(1, ...data);
      const h = Number(c.props.height ?? 160);
      if (c.props.kind === "line") {
        const W = 600;
        const pts = data.map((v, i) => `${(i / Math.max(1, data.length - 1)) * W},${h - (v / max) * h}`).join(" ");
        return (
          <div style={{ width: "100%", ...c.style }}>
            <svg viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" style={{ width: "100%", height: h, display: "block", overflow: "visible" }}>
              <polyline points={pts} fill="none" stroke="var(--xl-primary)" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        );
      }
      return (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: h, width: "100%", ...c.style }}>
          {data.map((v, i) => (
            <div key={i} style={{ flex: 1, height: `${Math.max(4, (v / max) * 100)}%`, background: "var(--xl-primary)", opacity: 0.86, borderRadius: 6 }} />
          ))}
        </div>
      );
    },
  },
  steps: {
    type: "steps",
    label: "步骤条",
    group: "数据",
    icon: "check",
    defaults: { props: { items: "需求,设计,开发,验收", active: 1 } },
    fields: [
      { key: "items", label: "步骤（逗号分隔）", kind: "text" },
      { key: "active", label: "当前序号", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const items = String(c.props.items ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const active = Number(c.props.active ?? 0);
      return (
        <div style={{ display: "flex", alignItems: "center", ...c.style }}>
          {items.map((it, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center" }}>
              <div
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 999,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 11,
                  fontWeight: 600,
                  background: i <= active ? "var(--xl-primary)" : "var(--xl-surface-alt)",
                  color: i <= active ? "var(--xl-primary-text)" : "var(--xl-text-muted)",
                  border: i <= active ? "none" : "1px solid var(--xl-border)",
                  flex: "none",
                }}
              >
                {i + 1}
              </div>
              <span style={{ fontSize: 12.5, margin: "0 12px 0 7px", color: i <= active ? "var(--xl-text)" : "var(--xl-text-muted)", whiteSpace: "nowrap" }}>{it}</span>
              {i < items.length - 1 ? <div style={{ width: 26, height: 1, background: "var(--xl-border)", marginRight: 10 }} /> : null}
            </div>
          ))}
        </div>
      );
    },
  },
  pagination: {
    type: "pagination",
    label: "分页",
    group: "数据",
    icon: "chevron",
    defaults: { props: { pages: 5, current: 2 } },
    fields: [
      { key: "pages", label: "总页数", kind: "number", min: 1, max: 30 },
      { key: "current", label: "当前页", kind: "number", min: 1, max: 30 },
    ],
    render: (c) => {
      const pages = Math.max(1, Number(c.props.pages ?? 5));
      const cur = Math.max(1, Number(c.props.current ?? 1));
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6, ...c.style }}>
          {Array.from({ length: pages }).map((_, i) => {
            const p = i + 1;
            const active = p === cur;
            return (
              <div
                key={p}
                style={{
                  minWidth: 30,
                  height: 30,
                  borderRadius: 8,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12.5,
                  fontWeight: active ? 600 : 400,
                  background: active ? "var(--xl-primary)" : "var(--xl-surface)",
                  color: active ? "var(--xl-primary-text)" : "var(--xl-text-muted)",
                  border: active ? "1px solid transparent" : "1px solid var(--xl-border)",
                }}
              >
                {p}
              </div>
            );
          })}
        </div>
      );
    },
  },
  breadcrumb: {
    type: "breadcrumb",
    label: "面包屑",
    group: "数据",
    icon: "chevron",
    defaults: { props: { items: "工作台,项目,原型详情" } },
    fields: [{ key: "items", label: "路径（逗号分隔）", kind: "text" }],
    render: (c) => {
      const items = String(c.props.items ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6, ...c.style }}>
          {items.map((it, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 12.5, color: i === items.length - 1 ? "var(--xl-text)" : "var(--xl-text-muted)", fontWeight: i === items.length - 1 ? 500 : 400 }}>{it}</span>
              {i < items.length - 1 ? <Ico name="chevron" size={12} color="var(--xl-text-muted)" /> : null}
            </div>
          ))}
        </div>
      );
    },
  },
  /* ------------------------------------------------------------ 表单扩展 */

  radio: {
    type: "radio",
    label: "单选组",
    group: "表单",
    icon: "check",
    defaults: { props: { label: "通知方式", options: "邮件通知,短信通知,站内信", selected: 0 }, style: { gap: 8 } },
    fields: [
      { key: "label", label: "组标题", kind: "text" },
      { key: "options", label: "选项（逗号分隔）", kind: "text" },
      { key: "selected", label: "选中序号", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const opts = String(c.props.options ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const sel = Number(c.props.selected ?? 0);
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, ...c.style }}>
          {c.props.label ? <span style={{ fontSize: 12.5, color: "var(--xl-text-muted)" }}>{c.props.label}</span> : null}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
            {opts.map((o, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 7, cursor: "pointer" }}>
                <span style={{ width: 17, height: 17, borderRadius: "var(--xl-r-full)", border: `1px solid ${i === sel ? "var(--xl-primary)" : "var(--xl-border-strong)"}`, background: "var(--xl-surface)", display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                  {i === sel ? <span style={{ width: 8, height: 8, borderRadius: "var(--xl-r-full)", background: "var(--xl-primary)" }} /> : null}
                </span>
                <span style={{ fontSize: 13, color: i === sel ? "var(--xl-text)" : "var(--xl-text-muted)" }}>{o}</span>
              </div>
            ))}
          </div>
        </div>
      );
    },
  },
  slider: {
    type: "slider",
    label: "滑杆",
    group: "表单",
    icon: "filter",
    defaults: { props: { label: "预算", value: 62, showValue: true } },
    fields: [
      { key: "label", label: "标题", kind: "text" },
      { key: "value", label: "数值 (0-100)", kind: "number", min: 0, max: 100 },
      { key: "showValue", label: "显示数值", kind: "bool" },
    ],
    render: (c) => {
      const v = Math.max(0, Math.min(100, Number(c.props.value ?? 50)));
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, ...c.style }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
            <span style={{ color: "var(--xl-text-muted)" }}>{c.props.label ?? "数值"}</span>
            {c.props.showValue ? <span style={{ color: "var(--xl-text)", fontWeight: 600 }}>{v}</span> : null}
          </div>
          <div style={{ position: "relative", height: 6, borderRadius: 999, background: "var(--xl-surface-alt)" }}>
            <div style={{ position: "absolute", inset: 0, width: `${v}%`, borderRadius: 999, background: "var(--xl-primary)" }} />
            <div style={{ position: "absolute", top: "50%", left: `${v}%`, width: 16, height: 16, marginLeft: -8, marginTop: -8, borderRadius: 999, background: "var(--xl-surface)", border: "1px solid var(--xl-border-strong)", boxShadow: "var(--xl-shadow-sm)" }} />
          </div>
        </div>
      );
    },
  },
  rate: {
    type: "rate",
    label: "评分",
    group: "表单",
    icon: "star",
    defaults: { props: { value: 4, max: 5, text: "4.8" } },
    fields: [
      { key: "value", label: "亮星数", kind: "number", min: 0, max: 10 },
      { key: "max", label: "总星数", kind: "number", min: 1, max: 10 },
      { key: "text", label: "右侧文字", kind: "text" },
    ],
    render: (c) => {
      const max = Number(c.props.max ?? 5);
      const v = Number(c.props.value ?? 4);
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6, ...c.style }}>
          {Array.from({ length: max }).map((_, i) => (
            <span key={i} style={{ color: i < v ? "var(--xl-primary)" : "var(--xl-border-strong)", display: "flex" }}>
              <Ico name="star" size={17} />
            </span>
          ))}
          {c.props.text ? <span style={{ fontSize: 12.5, color: "var(--xl-text-muted)", marginLeft: 4 }}>{c.props.text}</span> : null}
        </div>
      );
    },
  },
  upload: {
    type: "upload",
    label: "上传区",
    group: "表单",
    icon: "download",
    defaults: { props: { title: "拖拽文件到这里，或点击上传", hint: "支持 PNG / JPG / PDF，单个不超过 20MB" } },
    fields: [
      { key: "title", label: "主文案", kind: "text" },
      { key: "hint", label: "提示", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: "26px 20px", border: "1px dashed var(--xl-border-strong)", borderRadius: "var(--xl-r-lg)", background: "var(--xl-surface-alt)", ...c.style }}>
        <div style={{ width: 34, height: 34, borderRadius: "var(--xl-r-full)", background: "var(--xl-primary-soft)", color: "var(--xl-primary)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Ico name="plus" size={18} />
        </div>
        <div style={{ fontSize: 13, color: "var(--xl-text)" }}>{c.props.title ?? "上传文件"}</div>
        <div style={{ fontSize: 11.5, color: "var(--xl-text-muted)" }}>{c.props.hint ?? ""}</div>
      </div>
    ),
  },
  datePicker: {
    type: "datePicker",
    label: "日期选择",
    group: "表单",
    icon: "calendar",
    defaults: { props: { label: "发布日期", value: "2026-12-13" }, style: { widthMode: "fixed", width: 220 } },
    fields: [
      { key: "label", label: "字段名", kind: "text" },
      { key: "value", label: "显示值", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, ...c.style }}>
        <span style={{ fontSize: 12.5, color: "var(--xl-text-muted)" }}>{c.props.label ?? "日期"}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 11px", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-md)", background: "var(--xl-surface)" }}>
          <Ico name="calendar" size={15} color="var(--xl-text-muted)" />
          <span style={{ flex: 1, fontSize: 13, color: "var(--xl-text)" }}>{c.props.value ?? ""}</span>
          <Ico name="chevron" size={13} color="var(--xl-text-muted)" />
        </div>
      </div>
    ),
  },
  searchBar: {
    type: "searchBar",
    label: "搜索框",
    group: "表单",
    icon: "search",
    defaults: { props: { placeholder: "搜索项目、模板或成员", shortcut: "⌘K" }, style: { widthMode: "fixed", width: 320 } },
    fields: [
      { key: "placeholder", label: "占位提示", kind: "text" },
      { key: "shortcut", label: "快捷键提示", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "center", gap: 8, height: 38, padding: "0 12px", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-btn-radius, var(--xl-r-md))", background: "var(--xl-surface)", ...c.style }}>
        <Ico name="search" size={15} color="var(--xl-text-muted)" />
        <span style={{ flex: 1, fontSize: 13, color: "var(--xl-text-muted)" }}>{c.props.placeholder ?? "搜索"}</span>
        {c.props.shortcut ? <span style={{ fontSize: 10.5, color: "var(--xl-text-muted)", border: "1px solid var(--xl-border)", borderRadius: 5, padding: "1px 5px" }}>{c.props.shortcut}</span> : null}
      </div>
    ),
  },
  segmented: {
    type: "segmented",
    label: "分段控件",
    group: "表单",
    icon: "rows",
    defaults: { props: { options: "周,月,年", active: 1 }, style: { widthMode: "hug" } },
    fields: [
      { key: "options", label: "选项（逗号分隔）", kind: "text" },
      { key: "active", label: "选中序号", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const opts = String(c.props.options ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const active = Number(c.props.active ?? 0);
      return (
        <div style={{ display: "inline-flex", padding: 3, borderRadius: "var(--xl-r-md)", background: "var(--xl-surface-alt)", border: "1px solid var(--xl-border)", ...c.style }}>
          {opts.map((o, i) => (
            <span key={i} style={{ padding: "5px 12px", fontSize: 12.5, borderRadius: "var(--xl-r-sm)", fontWeight: i === active ? 600 : 400, background: i === active ? "var(--xl-surface)" : "transparent", color: i === active ? "var(--xl-text)" : "var(--xl-text-muted)", boxShadow: i === active ? "var(--xl-shadow-sm)" : "none" }}>{o}</span>
          ))}
        </div>
      );
    },
  },
  dropdown: {
    type: "dropdown",
    label: "下拉选择",
    group: "表单",
    icon: "chevron",
    defaults: { props: { label: "所属团队", value: "设计工程组" }, style: { widthMode: "fixed", width: 220 } },
    fields: [
      { key: "label", label: "字段名", kind: "text" },
      { key: "value", label: "当前值", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, ...c.style }}>
        <span style={{ fontSize: 12.5, color: "var(--xl-text-muted)" }}>{c.props.label ?? "选择"}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 11px", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-md)", background: "var(--xl-surface)" }}>
          <span style={{ flex: 1, fontSize: 13, color: "var(--xl-text)" }}>{c.props.value ?? "请选择"}</span>
          <Ico name="chevron" size={13} color="var(--xl-text-muted)" />
        </div>
      </div>
    ),
  },

  /* ------------------------------------------------------------ 反馈 */

  alert: {
    type: "alert",
    label: "提示条",
    group: "反馈",
    icon: "bell",
    defaults: { props: { tone: "info", title: "版本已更新", body: "新的组件库已经可用，刷新后生效。", close: true } },
    fields: [
      { key: "tone", label: "语气", kind: "select", options: [
        { value: "info", label: "信息" },
        { value: "success", label: "成功" },
        { value: "warning", label: "警告" },
        { value: "danger", label: "危险" },
      ] },
      { key: "title", label: "标题", kind: "text" },
      { key: "body", label: "正文", kind: "textarea" },
      { key: "close", label: "显示关闭", kind: "bool" },
    ],
    render: (c) => {
      const map: Record<string, string> = { info: "var(--xl-primary)", success: "var(--xl-success)", warning: "var(--xl-warning)", danger: "var(--xl-danger)" };
      const tone = String(c.props.tone ?? "info");
      const color = map[tone] ?? map.info;
      return (
        <div style={{ display: "flex", gap: 10, padding: "12px 14px", borderRadius: "var(--xl-r-md)", border: `1px solid ${color}`, background: "var(--xl-surface)", ...c.style }}>
          <span style={{ color, display: "flex", marginTop: 1 }}><Ico name="bell" size={16} /></span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.title}</div>
            {c.props.body ? <div style={{ fontSize: 12, color: "var(--xl-text-muted)", marginTop: 3 }}>{c.props.body}</div> : null}
          </div>
          {c.props.close ? <span style={{ color: "var(--xl-text-muted)", display: "flex" }}><Ico name="close" size={14} /></span> : null}
        </div>
      );
    },
  },
  toast: {
    type: "toast",
    label: "轻提示",
    group: "反馈",
    icon: "check",
    defaults: { props: { text: "已保存到工作区", tone: "success" }, style: { widthMode: "hug" } },
    fields: [
      { key: "text", label: "文案", kind: "text" },
      { key: "tone", label: "语气", kind: "select", options: [
        { value: "success", label: "成功" },
        { value: "info", label: "信息" },
      ] },
    ],
    render: (c) => (
      <div style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "9px 14px", borderRadius: "var(--xl-btn-radius, var(--xl-r-md))", background: "var(--xl-surface)", border: "1px solid var(--xl-border)", boxShadow: "var(--xl-shadow-md)", ...c.style }}>
        <span style={{ width: 18, height: 18, borderRadius: 999, background: c.props.tone === "info" ? "var(--xl-primary-soft)" : "var(--xl-primary-soft)", color: "var(--xl-primary)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Ico name={c.props.tone === "info" ? "bell" : "check"} size={12} />
        </span>
        <span style={{ fontSize: 12.5, color: "var(--xl-text)" }}>{c.props.text}</span>
      </div>
    ),
  },
  skeleton: {
    type: "skeleton",
    label: "骨架屏",
    group: "反馈",
    icon: "rows",
    defaults: { props: { rows: 3, avatar: true } },
    fields: [
      { key: "rows", label: "行数", kind: "number", min: 1, max: 8 },
      { key: "avatar", label: "左侧头像", kind: "bool" },
    ],
    render: (c) => {
      const rows = Math.max(1, Number(c.props.rows ?? 3));
      return (
        <div style={{ display: "flex", gap: 12, ...c.style }}>
          {c.props.avatar ? <span style={{ width: 38, height: 38, borderRadius: 999, background: "var(--xl-surface-alt)", border: "1px solid var(--xl-border)", flex: "none" }} /> : null}
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
            {Array.from({ length: rows }).map((_, i) => (
              <span key={i} style={{ height: i === 0 ? 14 : 10, width: `${[88, 62, 74, 54][i % 4]}%`, borderRadius: 4, background: "var(--xl-surface-alt)", border: "1px solid var(--xl-border)" }} />
            ))}
          </div>
        </div>
      );
    },
  },
  emptyState: {
    type: "emptyState",
    label: "空状态",
    group: "反馈",
    icon: "square",
    defaults: { props: { title: "还没有内容", body: "从组件库拖入第一个元素，开始搭你的页面。", action: "新建区块" } },
    fields: [
      { key: "title", label: "标题", kind: "text" },
      { key: "body", label: "说明", kind: "text" },
      { key: "action", label: "按钮文字", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "28px 20px", ...c.style }}>
        <div style={{ width: 46, height: 46, borderRadius: "var(--xl-r-lg)", background: "var(--xl-surface-alt)", border: "1px solid var(--xl-border)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--xl-text-muted)" }}>
          <Ico name="square" size={20} />
        </div>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.title}</div>
        <div style={{ fontSize: 12, color: "var(--xl-text-muted)", textAlign: "center", maxWidth: 260 }}>{c.props.body}</div>
        {c.props.action ? <span style={{ marginTop: 4, padding: "7px 14px", fontSize: 12.5, fontWeight: 600, borderRadius: "var(--xl-btn-radius, var(--xl-r-md))", background: "var(--xl-primary)", color: "var(--xl-primary-text)" }}>{c.props.action}</span> : null}
      </div>
    ),
  },

  /* ------------------------------------------------------------ 内容 · 媒体 */

  timeline: {
    type: "timeline",
    label: "时间轴",
    group: "内容",
    icon: "clock",
    defaults: { props: { items: "提交需求,设计评审通过,开发完成,等待验收", active: 2 } },
    fields: [
      { key: "items", label: "节点（逗号分隔）", kind: "text" },
      { key: "active", label: "当前节点", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const items = String(c.props.items ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const active = Number(c.props.active ?? 0);
      return (
        <div style={{ display: "flex", flexDirection: "column", ...c.style }}>
          {items.map((it, i) => (
            <div key={i} style={{ display: "flex", gap: 10 }}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 14 }}>
                <span style={{ width: 9, height: 9, borderRadius: 999, marginTop: 5, background: i <= active ? "var(--xl-primary)" : "var(--xl-border-strong)", flex: "none" }} />
                {i < items.length - 1 ? <span style={{ flex: 1, width: 1, background: "var(--xl-border)", minHeight: 18 }} /> : null}
              </div>
              <div style={{ paddingBottom: 12 }}>
                <div style={{ fontSize: 12.5, color: i <= active ? "var(--xl-text)" : "var(--xl-text-muted)", fontWeight: i === active ? 600 : 400 }}>{it}</div>
              </div>
            </div>
          ))}
        </div>
      );
    },
  },
  codeBlock: {
    type: "codeBlock",
    label: "代码块",
    group: "媒体",
    icon: "code",
    defaults: { props: { title: "terminal", code: "npm run build\n✓ 137 modules transformed\n✓ built in 1.42s" } },
    fields: [
      { key: "title", label: "标题", kind: "text" },
      { key: "code", label: "代码", kind: "textarea" },
    ],
    render: (c) => (
      <div style={{ borderRadius: "var(--xl-r-md)", overflow: "hidden", background: "#0B111C", border: "1px solid #1E2A3C", ...c.style }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, padding: "8px 10px", borderBottom: "1px solid #1E2A3C" }}>
          <span style={{ width: 7, height: 7, borderRadius: 999, background: "#FF5F57" }} />
          <span style={{ width: 7, height: 7, borderRadius: 999, background: "#FEBC2E" }} />
          <span style={{ width: 7, height: 7, borderRadius: 999, background: "#28C840" }} />
          <span style={{ marginLeft: 6, fontSize: 10.5, color: "#8B93A7" }}>{c.props.title ?? "terminal"}</span>
        </div>
        <pre style={{ margin: 0, padding: "12px 14px", fontSize: 12, lineHeight: 1.7, color: "#D6E4F0", fontFamily: "var(--xl-mono)", whiteSpace: "pre-wrap" }}>{c.props.code ?? ""}</pre>
      </div>
    ),
  },
  quote: {
    type: "quote",
    label: "引用段",
    group: "媒体",
    icon: "text",
    defaults: { props: { text: "设计不是装饰，而是把复杂的事情讲清楚。", author: "— 小逻设计手册" } },
    fields: [
      { key: "text", label: "引用内容", kind: "textarea" },
      { key: "author", label: "署名", kind: "text" },
    ],
    render: (c) => (
      <div style={{ padding: "4px 0 4px 14px", borderLeft: "3px solid var(--xl-primary)", ...c.style }}>
        <div style={{ fontSize: 16, lineHeight: 1.7, color: "var(--xl-text)" }}>{c.props.text}</div>
        {c.props.author ? <div style={{ fontSize: 11.5, color: "var(--xl-text-muted)", marginTop: 6 }}>{c.props.author}</div> : null}
      </div>
    ),
  },
  video: {
    type: "video",
    label: "视频封面",
    group: "媒体",
    icon: "video",
    defaults: { props: { title: "产品演示 · 3 分钟上手", duration: "03:24" }, style: { widthMode: "fill" } },
    fields: [
      { key: "title", label: "标题", kind: "text" },
      { key: "duration", label: "时长", kind: "text" },
    ],
    render: (c) => (
      <div style={{ position: "relative", height: 190, borderRadius: "var(--xl-r-lg)", overflow: "hidden", background: "linear-gradient(135deg, #1B2A46 0%, #0E1524 60%, #2A1B3D 100%)", ...c.style }}>
        <div style={{ position: "absolute", inset: 0, background: "radial-gradient(60% 50% at 20% 20%, rgba(99,102,241,.35), transparent 70%)" }} />
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span style={{ width: 52, height: 52, borderRadius: 999, background: "rgba(255,255,255,.92)", color: "#111827", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 10px 30px rgba(0,0,0,.35)" }}>
            <Ico name="play" size={22} />
          </span>
        </div>
        <div style={{ position: "absolute", left: 14, bottom: 12, right: 14, display: "flex", alignItems: "center", justifyContent: "space-between", color: "#fff" }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>{c.props.title}</span>
          <span style={{ fontSize: 11, background: "rgba(0,0,0,.45)", padding: "2px 6px", borderRadius: 4 }}>{c.props.duration}</span>
        </div>
      </div>
    ),
  },
  map: {
    type: "map",
    label: "地图卡",
    group: "媒体",
    icon: "location",
    defaults: { props: { label: "广州 · 天河", sub: "体育西路 103 号" } },
    fields: [
      { key: "label", label: "地点名", kind: "text" },
      { key: "sub", label: "副标题", kind: "text" },
    ],
    render: (c) => (
      <div style={{ position: "relative", height: 180, borderRadius: "var(--xl-r-lg)", overflow: "hidden", border: "1px solid var(--xl-border)", background: "linear-gradient(90deg, transparent 0 46%, var(--xl-surface-alt) 46% 54%, transparent 54%), linear-gradient(0deg, transparent 0 42%, var(--xl-surface-alt) 42% 50%, transparent 50%), var(--xl-surface)", ...c.style }}>
        <div style={{ position: "absolute", left: "58%", top: "38%", width: 12, height: 12, borderRadius: 999, background: "var(--xl-primary)", boxShadow: "0 0 0 5px var(--xl-primary-soft)" }} />
        <div style={{ position: "absolute", left: 12, bottom: 12, padding: "8px 11px", borderRadius: "var(--xl-r-md)", background: "var(--xl-surface)", border: "1px solid var(--xl-border)", boxShadow: "var(--xl-shadow-sm)" }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.label}</div>
          <div style={{ fontSize: 11, color: "var(--xl-text-muted)", marginTop: 2 }}>{c.props.sub}</div>
        </div>
      </div>
    ),
  },
  carousel: {
    type: "carousel",
    label: "轮播图",
    group: "媒体",
    icon: "image",
    defaults: { props: { slides: 3, active: 0, height: 210 } },
    fields: [
      { key: "slides", label: "页数", kind: "number", min: 1, max: 8 },
      { key: "active", label: "当前页", kind: "number", min: 0, max: 8 },
      { key: "height", label: "高度", kind: "number", min: 120, max: 420 },
    ],
    render: (c) => {
      const dotCount = Math.max(1, Number(c.props.slides ?? 3));
      const active = Number(c.props.active ?? 0);
      const h = Number(c.props.height ?? 210);
      return (
        <div style={{ position: "relative", height: h, borderRadius: "var(--xl-r-lg)", overflow: "hidden", background: "linear-gradient(120deg, var(--xl-primary-soft), var(--xl-surface-alt))", border: "1px solid var(--xl-border)", ...c.style }}>
          <span style={{ position: "absolute", left: 12, top: "50%", marginTop: -16, width: 32, height: 32, borderRadius: 999, background: "var(--xl-surface)", color: "var(--xl-text)", display: "flex", alignItems: "center", justifyContent: "center", transform: "rotate(180deg)", boxShadow: "var(--xl-shadow-sm)" }}><Ico name="chevron" size={14} /></span>
          <span style={{ position: "absolute", right: 12, top: "50%", marginTop: -16, width: 32, height: 32, borderRadius: 999, background: "var(--xl-surface)", color: "var(--xl-text)", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "var(--xl-shadow-sm)" }}><Ico name="chevron" size={14} /></span>
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 12, display: "flex", justifyContent: "center", gap: 5 }}>
            {Array.from({ length: dotCount }).map((_, i) => (
              <span key={i} style={{ width: i === active ? 16 : 6, height: 6, borderRadius: 999, background: i === active ? "var(--xl-primary)" : "var(--xl-border-strong)" }} />
            ))}
          </div>
        </div>
      );
    },
  },

  /* ------------------------------------------------------------ 导航 · 电商 */

  footer: {
    type: "footer",
    label: "页脚",
    group: "导航",
    icon: "rows",
    defaults: { props: { copyright: "© 2026 小逻 Agent OS", links: "隐私,条款,帮助中心" }, style: { bg: "surface", paddingY: 16, paddingX: 20, borderWidth: 1, borderColor: "border", borderSide: "top" } },
    fields: [
      { key: "copyright", label: "版权信息", kind: "text" },
      { key: "links", label: "链接（逗号分隔）", kind: "text" },
    ],
    render: (c) => {
      const links = String(c.props.links ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      return (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, ...c.style }}>
          <span style={{ fontSize: 11.5, color: "var(--xl-text-muted)" }}>{c.props.copyright}</span>
          <div style={{ display: "flex", gap: 14 }}>
            {links.map((l, i) => <span key={i} style={{ fontSize: 11.5, color: "var(--xl-text-muted)" }}>{l}</span>)}
          </div>
        </div>
      );
    },
  },
  navLinks: {
    type: "navLinks",
    label: "导航链接",
    group: "导航",
    icon: "rows",
    defaults: { props: { items: "工作台,模板,数据,设置", active: 0 }, style: { widthMode: "hug" } },
    fields: [
      { key: "items", label: "链接（逗号分隔）", kind: "text" },
      { key: "active", label: "选中序号", kind: "number", min: 0, max: 10 },
    ],
    render: (c) => {
      const items = String(c.props.items ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const active = Number(c.props.active ?? 0);
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 4, ...c.style }}>
          {items.map((it, i) => (
            <span key={i} style={{ padding: "7px 11px", fontSize: 12.5, borderRadius: "var(--xl-r-sm)", color: i === active ? "var(--xl-text)" : "var(--xl-text-muted)", fontWeight: i === active ? 600 : 400, background: i === active ? "var(--xl-primary-soft)" : "transparent" }}>{it}</span>
          ))}
        </div>
      );
    },
  },
  toolbar: {
    type: "toolbar",
    label: "工具条",
    group: "导航",
    icon: "settings",
    defaults: { props: { hint: "共 8 个原型" }, style: { widthMode: "fill" } },
    fields: [{ key: "hint", label: "左侧说明", kind: "text" }],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "center", gap: 8, ...c.style }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--xl-text-muted)" }}>{c.props.hint}</span>
        {["filter", "download", "plus"].map((n) => (
          <span key={n} style={{ width: 28, height: 28, borderRadius: "var(--xl-r-sm)", border: "1px solid var(--xl-border)", background: "var(--xl-surface)", color: "var(--xl-text-muted)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Ico name={n} size={14} />
          </span>
        ))}
      </div>
    ),
  },
  drawer: {
    type: "drawer",
    label: "抽屉面板",
    group: "容器",
    container: true,
    icon: "rows",
    hint: "右侧滑出的详情/筛选面板",
    defaults: {
      style: { widthMode: "fixed", width: 340, heightMode: "fill", bg: "surface", padding: 20, gap: 12, borderWidth: 1, borderColor: "border", borderSide: "left", shadow: "lg" },
      layout: { mode: "absolute", x: 940, y: 0 },
    },
    fields: [],
  },
  productCard: {
    type: "productCard",
    label: "商品卡",
    group: "电商",
    icon: "cart",
    defaults: { props: { title: "小逻工作台 Pro 年卡", price: "¥ 268", note: "含 10 个项目空间", tag: "限时" }, style: { widthMode: "fixed", width: 220 } },
    fields: [
      { key: "title", label: "商品名", kind: "text" },
      { key: "price", label: "价格", kind: "text" },
      { key: "note", label: "说明", kind: "text" },
      { key: "tag", label: "角标", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-lg)", overflow: "hidden", background: "var(--xl-surface)", ...c.style }}>
        <div style={{ position: "relative", height: 120, background: "linear-gradient(135deg, var(--xl-primary-soft), var(--xl-surface-alt))", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Ico name="cart" size={30} color="var(--xl-primary)" />
          {c.props.tag ? <span style={{ position: "absolute", left: 8, top: 8, fontSize: 10, padding: "2px 6px", borderRadius: 4, background: "var(--xl-primary)", color: "var(--xl-primary-text)" }}>{c.props.tag}</span> : null}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 12 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.title}</div>
          <div style={{ fontSize: 11, color: "var(--xl-text-muted)" }}>{c.props.note}</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 4 }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: "var(--xl-primary)" }}>{c.props.price}</span>
            <span style={{ fontSize: 10.5, color: "var(--xl-text-muted)" }}>/ 年</span>
          </div>
          <span style={{ marginTop: 2, height: 30, borderRadius: "var(--xl-btn-radius, var(--xl-r-md))", background: "var(--xl-primary)", color: "var(--xl-primary-text)", fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center" }}>立即开通</span>
        </div>
      </div>
    ),
  },
  priceTag: {
    type: "priceTag",
    label: "价格牌",
    group: "电商",
    icon: "tag",
    defaults: { props: { amount: "¥ 268", period: "/ 年", note: "早鸟价，仅限本周" }, style: { widthMode: "hug" } },
    fields: [
      { key: "amount", label: "金额", kind: "text" },
      { key: "period", label: "周期", kind: "text" },
      { key: "note", label: "备注", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 2, ...c.style }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
          <span style={{ fontSize: 28, fontWeight: 700, color: "var(--xl-text)" }}>{c.props.amount}</span>
          <span style={{ fontSize: 12, color: "var(--xl-text-muted)" }}>{c.props.period}</span>
        </div>
        <span style={{ fontSize: 11, color: "var(--xl-text-muted)" }}>{c.props.note}</span>
      </div>
    ),
  },
  coupon: {
    type: "coupon",
    label: "优惠券",
    group: "电商",
    icon: "tag",
    defaults: { props: { value: "¥30", condition: "满 199 可用", code: "XL30" }, style: { widthMode: "fixed", width: 260 } },
    fields: [
      { key: "value", label: "面额", kind: "text" },
      { key: "condition", label: "门槛", kind: "text" },
      { key: "code", label: "券码", kind: "text" },
    ],
    render: (c) => (
      <div style={{ display: "flex", alignItems: "stretch", border: "1px dashed var(--xl-primary)", borderRadius: "var(--xl-r-md)", overflow: "hidden", background: "var(--xl-primary-soft)", ...c.style }}>
        <div style={{ width: 78, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "12px 0", borderRight: "1px dashed var(--xl-primary)" }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: "var(--xl-primary)" }}>{c.props.value}</span>
          <span style={{ fontSize: 10, color: "var(--xl-text-muted)" }}>优惠券</span>
        </div>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 3, padding: "10px 12px" }}>
          <span style={{ fontSize: 12.5, color: "var(--xl-text)" }}>{c.props.condition}</span>
          <span style={{ fontSize: 10.5, color: "var(--xl-text-muted)", fontFamily: "var(--xl-mono)" }}>券码 {c.props.code}</span>
        </div>
      </div>
    ),
  },
  comment: {
    type: "comment",
    label: "评论",
    group: "电商",
    icon: "smile",
    defaults: { props: { name: "阿哲", time: "2 小时前", text: "这个原型工具终于能拖出像样的界面了，组件也比之前丰富。", likes: 12 } },
    fields: [
      { key: "name", label: "昵称", kind: "text" },
      { key: "time", label: "时间", kind: "text" },
      { key: "text", label: "评论内容", kind: "textarea" },
      { key: "likes", label: "点赞数", kind: "number", min: 0, max: 999 },
    ],
    render: (c) => (
      <div style={{ display: "flex", gap: 10, ...c.style }}>
        <span style={{ width: 32, height: 32, borderRadius: 999, background: "var(--xl-primary-soft)", color: "var(--xl-primary)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600, flex: "none" }}>{String(c.props.name ?? "U").slice(0, 1)}</span>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.name}</span>
            <span style={{ fontSize: 10.5, color: "var(--xl-text-muted)" }}>{c.props.time}</span>
          </div>
          <div style={{ fontSize: 12.5, lineHeight: 1.6, color: "var(--xl-text)", marginTop: 4 }}>{c.props.text}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 6, fontSize: 10.5, color: "var(--xl-text-muted)" }}>
            <Ico name="star" size={12} color="var(--xl-text-muted)" /> {c.props.likes}
          </div>
        </div>
      </div>
    ),
  },
  chatBubble: {
    type: "chatBubble",
    label: "聊天气泡",
    group: "电商",
    icon: "smile",
    defaults: { props: { side: "left", name: "小逻", text: "今晚把首页原型拼完，明早给你看。", time: "21:08" } },
    fields: [
      { key: "side", label: "方向", kind: "select", options: [
        { value: "left", label: "左侧" },
        { value: "right", label: "右侧" },
      ] },
      { key: "name", label: "昵称", kind: "text" },
      { key: "text", label: "内容", kind: "textarea" },
      { key: "time", label: "时间", kind: "text" },
    ],
    render: (c) => {
      const right = c.props.side === "right";
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: right ? "flex-end" : "flex-start", gap: 4, ...c.style }}>
          <span style={{ fontSize: 10.5, color: "var(--xl-text-muted)" }}>{c.props.name} · {c.props.time}</span>
          <div style={{ maxWidth: "78%", padding: "9px 12px", borderRadius: "var(--xl-r-md)", background: right ? "var(--xl-primary)" : "var(--xl-surface)", color: right ? "var(--xl-primary-text)" : "var(--xl-text)", border: right ? "1px solid transparent" : "1px solid var(--xl-border)", fontSize: 12.5, lineHeight: 1.6 }}>{c.props.text}</div>
        </div>
      );
    },
  },
  calendar: {
    type: "calendar",
    label: "日历",
    group: "数据",
    icon: "calendar",
    defaults: { props: { month: "2026 年 12 月", highlight: 13 }, style: { widthMode: "fixed", width: 260 } },
    fields: [
      { key: "month", label: "月份", kind: "text" },
      { key: "highlight", label: "高亮日期", kind: "number", min: 1, max: 31 },
    ],
    render: (c) => {
      const hi = Number(c.props.highlight ?? 13);
      return (
        <div style={{ padding: 12, border: "1px solid var(--xl-border)", borderRadius: "var(--xl-r-md)", background: "var(--xl-surface)", ...c.style }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--xl-text)" }}>{c.props.month}</span>
            <div style={{ display: "flex", gap: 4 }}>
              <Ico name="chevron" size={12} color="var(--xl-text-muted)" />
              <Ico name="chevron" size={12} color="var(--xl-text-muted)" />
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
            {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
              <span key={d} style={{ fontSize: 10, textAlign: "center", color: "var(--xl-text-muted)", paddingBottom: 2 }}>{d}</span>
            ))}
            {Array.from({ length: 35 }).map((_, i) => {
              const day = i - 1;
              const valid = day >= 1 && day <= 31;
              const active = day === hi;
              return (
                <span key={i} style={{ height: 24, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, borderRadius: 4, background: active ? "var(--xl-primary)" : "transparent", color: active ? "var(--xl-primary-text)" : valid ? "var(--xl-text)" : "transparent", fontWeight: active ? 600 : 400 }}>{valid ? day : ""}</span>
              );
            })}
          </div>
        </div>
      );
    },
  },
  keyValue: {
    type: "keyValue",
    label: "键值明细",
    group: "数据",
    icon: "rows",
    defaults: { props: { items: "项目,小逻原型工坊;负责人,阿哲;更新时间,2026-12-13;状态,进行中" } },
    fields: [{ key: "items", label: "内容（分号隔行，逗号分列）", kind: "textarea" }],
    render: (c) => {
      const rows = String(c.props.items ?? "").split(";").map((r) => r.split(",")).filter((r) => r.length >= 2);
      return (
        <div style={{ display: "flex", flexDirection: "column", ...c.style }}>
          {rows.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: 12, padding: "8px 0", borderTop: i === 0 ? "none" : "1px solid var(--xl-border)" }}>
              <span style={{ width: 92, flex: "none", fontSize: 11.5, color: "var(--xl-text-muted)" }}>{r[0]}</span>
              <span style={{ fontSize: 12, color: "var(--xl-text)" }}>{r.slice(1).join(",")}</span>
            </div>
          ))}
        </div>
      );
    },
  },

  instance: {
    type: "instance",
    label: "母版实例",
    group: "母版",
    icon: "layers",
    hint: "跟随母版联动；要单独改就「解除」",
    defaults: { props: { masterId: "" }, style: { widthMode: "fill", heightMode: "hug" }, layout: { mode: "stack", direction: "column" } },
    fields: [],
    // 真正的渲染在 renderer 里展开母版，这里只兜底
    render: (c) => <div style={{ ...c.style, color: "var(--xl-text-muted)", fontSize: 12 }}>母版实例</div>,
  },
};

export const PALETTE: { group: string; types: string[] }[] = [
  { group: "容器", types: ["frame", "stack", "grid", "card", "navbar", "sidebar", "drawer", "modal"] },
  { group: "基础", types: ["heading", "text", "button", "icon", "image", "divider", "spacer"] },
  { group: "表单", types: ["input", "textarea", "select", "switch", "checkbox", "radio", "slider", "rate", "upload", "datePicker", "searchBar", "segmented", "dropdown"] },
  { group: "反馈", types: ["alert", "toast", "skeleton", "emptyState"] },
  { group: "导航", types: ["navLinks", "tabs", "steps", "breadcrumb", "pagination", "toolbar", "footer"] },
  { group: "数据", types: ["tag", "avatar", "listRow", "progress", "stat", "table", "chart", "timeline", "calendar", "keyValue"] },
  { group: "媒体", types: ["video", "map", "carousel", "quote", "codeBlock"] },
  { group: "电商", types: ["productCard", "priceTag", "coupon", "comment", "chatBubble"] },
];

export const CONTAINER_TYPES = new Set(Object.values(REGISTRY).filter((d) => d.container).map((d) => d.type));
export const ALL_TYPES = new Set(Object.keys(REGISTRY));
export const isContainer = (type: string): boolean => CONTAINER_TYPES.has(type);

export function createNode(type: string): ProtoNode {
  const def = REGISTRY[type] ?? REGISTRY.frame;
  return {
    id: `n_${Math.random().toString(36).slice(2, 8)}`,
    type: def.type,
    props: { ...(def.defaults?.props ?? {}) },
    style: { ...(def.defaults?.style ?? {}) },
    layout: { ...(def.defaults?.layout ?? {}) },
    children: def.container ? [] : undefined,
  };
}
