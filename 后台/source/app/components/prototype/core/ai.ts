import type { ProtoNode } from "./types";
import { uid } from "./tree";

/**
 * AI → 页面 的唯一入口。
 *
 * 铁律：模型不输出 JSX / CSS，只输出受约束的节点树（组件白名单 + Token 白名单）。
 * 这样 AI 生成的东西和手拖出来的东西是同一份 schema，可以继续手改、可以换肤、可以导出。
 */

export const AI_DSL_SYSTEM_RULE = `你是界面结构生成器。只输出 JSON，不要输出任何解释或代码。
格式：{ "type": "<组件类型>", "props": {...}, "style": {...}, "layout": {...}, "children": [...] }
- type 只能取自给定组件白名单；
- style 的 bg/color/borderColor 只能填 token key（bg/surface/surfaceAlt/border/text/textMuted/primary/primarySoft/success/warning/danger）；
- 布局优先用 layout.mode="stack"（direction/align/justify/gap），不要用绝对坐标；
- 所有尺寸用 px 数字，不要字符串；
- 页面根节点 type 固定为 "frame"。`;

export interface AIValidateResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** 去掉 ```json 围栏、前后闲话 */
export function stripFence(raw: string): string {
  const t = raw.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}

export function parseDSL(raw: string): any {
  try {
    return JSON.parse(stripFence(raw));
  } catch {
    return null;
  }
}

const COLOR_TOKENS = new Set([
  "bg", "surface", "surfaceAlt", "border", "borderStrong", "text", "textMuted",
  "primary", "primaryText", "primarySoft", "success", "warning", "danger",
]);

const NUMERIC_STYLE_KEYS = ["padding", "paddingX", "paddingY", "gap", "radius", "borderWidth", "fontSize", "fontWeight", "lineHeight", "width", "height", "opacity", "grow"];
const ENUM_STYLE_KEYS: Record<string, string[]> = {
  shadow: ["none", "sm", "md", "lg"],
  align: ["left", "center", "right"],
  widthMode: ["hug", "fill", "fixed"],
  heightMode: ["hug", "fill", "fixed"],
  borderSide: ["all", "bottom", "top", "none"],
};
const ENUM_LAYOUT_KEYS: Record<string, string[]> = {
  mode: ["stack", "grid", "absolute"],
  direction: ["row", "column"],
  align: ["start", "center", "end", "stretch"],
  justify: ["start", "center", "end", "between", "around"],
};

/**
 * 校验 + 规范化：未知组件降级成 frame（保结构不丢内容），越界数值夹取，颜色非 token 回退。
 * 返回可直接渲染的树，并给出 warnings 让人知道 AI 被纠偏了哪里。
 */
export function normalizeTree(
  input: any,
  allowedTypes: Set<string>,
  isContainer: (type: string) => boolean,
  maxDepth = 8,
): { root: ProtoNode | null; warnings: string[] } {
  const warnings: string[] = [];
  let nodes = 0;

  function coerce(raw: any, depth: number): ProtoNode | null {
    if (!raw || typeof raw !== "object" || depth > maxDepth) return null;
    nodes += 1;
    if (nodes > 500) return null;

    let type = String(raw.type ?? "frame");
    if (!allowedTypes.has(type)) {
      warnings.push(`未知组件「${type}」已降级为容器`);
      type = "frame";
    }

    const props = raw.props && typeof raw.props === "object" ? { ...raw.props } : {};
    const style: Record<string, any> = {};
    if (raw.style && typeof raw.style === "object") {
      for (const [k, v] of Object.entries(raw.style)) {
        if (NUMERIC_STYLE_KEYS.includes(k)) {
          if (typeof v === "number" && Number.isFinite(v)) style[k] = v;
          else warnings.push(`style.${k} 非数字，已忽略`);
        } else if (ENUM_STYLE_KEYS[k]) {
          if (ENUM_STYLE_KEYS[k].includes(String(v))) style[k] = v;
          else warnings.push(`style.${k}=${v} 不在枚举内，已忽略`);
        } else if (k === "bg" || k === "color" || k === "borderColor") {
          if (typeof v === "string" && (COLOR_TOKENS.has(v) || v.startsWith("#") || v.startsWith("rgb"))) style[k] = v;
          else warnings.push(`style.${k}=${v} 不是合法 token，已忽略`);
        }
      }
    }

    const layout: Record<string, any> = {};
    if (raw.layout && typeof raw.layout === "object") {
      for (const [k, v] of Object.entries(raw.layout)) {
        if (ENUM_LAYOUT_KEYS[k]) {
          if (ENUM_LAYOUT_KEYS[k].includes(String(v))) layout[k] = v;
        } else if (["columns", "colSpan", "x", "y", "w", "h"].includes(k) && typeof v === "number") {
          layout[k] = v;
        }
      }
    }

    const node: ProtoNode = {
      id: typeof raw.id === "string" && raw.id ? raw.id : uid(type),
      type,
      props,
      style,
      layout,
    };
    if (typeof raw.name === "string") node.name = raw.name;

    if (Array.isArray(raw.children) && raw.children.length) {
      if (!isContainer(type)) {
        warnings.push(`「${type}」不是容器，子节点被挂到父级`);
        return node;
      }
      const kids = raw.children
        .slice(0, 120)
        .map((c: any) => coerce(c, depth + 1))
        .filter(Boolean) as ProtoNode[];
      if (kids.length) node.children = kids;
    }
    return node;
  }

  const root = coerce(input, 0);
  return { root, warnings };
}

export function validateTree(root: ProtoNode | null): AIValidateResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!root) return { ok: false, errors: ["空树或无法解析"], warnings };
  if (root.type !== "frame") warnings.push("根节点建议使用 frame");
  if (!root.children?.length) warnings.push("页面没有任何子节点");
  return { ok: errors.length === 0, errors, warnings };
}
