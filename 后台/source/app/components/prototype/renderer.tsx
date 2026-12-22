"use client";
import { cloneElement, isValidElement } from "react";
import type { CSSProperties, DragEvent, MouseEvent, PointerEvent, ReactElement } from "react";
import type { Breakpoint, Master, ProtoNode, ProtoPage } from "./core/types";
import type { ThemeTokens } from "./core/tokens";
import { themeVars } from "./core/tokens";
import { containerStyle, leafStyle, childAxis } from "./core/style";
import { resolveNode } from "./core/resolve";
import { REGISTRY, isContainer } from "./registry";

export interface CanvasProps {
  page: ProtoPage;
  theme: ThemeTokens;
  mode: "edit" | "preview";
  bp?: Breakpoint;
  selectedId?: string | null;
  /** 多选：这些节点也画选中框（主选中仍是 selectedId） */
  selectedIds?: string[];
  hoverId?: string | null;
  dropId?: string | null;
  onSelect?: (id: string | null, e?: MouseEvent) => void;
  onHover?: (id: string | null) => void;
  onDropNode?: (id: string) => void;
  onMoveStart?: (id: string, e: PointerEvent) => void;
  /** 右键节点：打开画布菜单 */
  onNodeContext?: (id: string, e: MouseEvent) => void;
  /** 母版库：实例节点靠它展开内容 */
  masters?: Master[];
}

export function PageCanvas(props: CanvasProps) {
  const { page, theme, mode } = props;
  const vars = themeVars(theme) as unknown as CSSProperties;
  return (
    <div
      style={{
        ...vars,
        width: page.width,
        height: page.height,
        background: "var(--xl-page-bg)",
        fontFamily: "var(--xl-font)",
        letterSpacing: "var(--xl-tracking)",
        color: "var(--xl-text)",
        position: "relative",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        userSelect: mode === "edit" ? "none" : undefined,
      }}
      onClick={(e) => {
        e.stopPropagation();
        props.onSelect?.(null);
      }}
    >
      {renderNode(page.root, props, "column", true)}
    </div>
  );
}

function ringOf(node: ProtoNode, props: CanvasProps): "select" | "hover" | "drop" | null {
  if (props.mode === "preview") return null;
  if (props.selectedId === node.id || props.selectedIds?.includes(node.id)) return "select";
  if (props.dropId === node.id) return "drop";
  if (props.hoverId === node.id) return "hover";
  return null;
}

function renderNode(node: ProtoNode, props: CanvasProps, parentDir: "row" | "column" | undefined, isRoot = false): ReactElement | null {
  if (node.hidden) return null;
  const def = REGISTRY[node.type];
  if (!def) return null;
  const bp = props.bp ?? "desktop";
  const resolved = resolveNode(node, bp);
  if (resolved.hidden) return null;
  const ring = ringOf(node, props);
  const editing = props.mode === "edit";

  const handlers = editing
    ? {
        "data-id": node.id,
        onClick: (e: MouseEvent) => {
          e.stopPropagation();
          props.onSelect?.(node.id, e);
        },
        onDragOver: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          props.onHover?.(node.id);
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          props.onDropNode?.(node.id);
        },
        onPointerDown: (e: PointerEvent) => {
          props.onMoveStart?.(node.id, e);
        },
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          props.onNodeContext?.(node.id, e);
        },
      }
    : {};

  /* 实例：外壳是当前节点（可选可拖），里面惰性展开母版内容，点进去仍然选中实例本身 */
  if (node.type === "instance") {
    const master = props.masters?.find((m) => m.id === node.props.masterId);
    const boxStyle: CSSProperties = {
      ...containerStyle(resolved, ring, parentDir),
      display: "flex",
      flexDirection: "column",
    };
    return (
      <div key={node.id} {...handlers} style={boxStyle} data-master={node.props.masterId}>
        {master ? (
          renderNode(master.root, { ...props, mode: "preview", selectedId: null, hoverId: null, dropId: null }, "column")
        ) : editing ? (
          <div
            style={{
              minHeight: 56,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              border: "1px dashed var(--xl-danger)",
              borderRadius: 8,
              color: "var(--xl-danger)",
              fontSize: 12,
            }}
          >
            母版已删除
          </div>
        ) : null}
      </div>
    );
  }

  if (isContainer(node.type)) {
    const children = node.children ?? [];
    const boxStyle = isRoot
      ? { ...containerStyle(resolved, ring), flex: "1 1 auto", minHeight: 0 }
      : containerStyle(resolved, ring, parentDir);
    const axis = childAxis(resolved);
    return (
      <div key={node.id} {...handlers} style={boxStyle}>
        {children.length > 0
          ? children.map((c) => renderNode(c, props, axis))
          : editing && (
              <div
                style={{
                  pointerEvents: "none",
                  minHeight: 56,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  border: "1px dashed var(--xl-border-strong)",
                  borderRadius: 8,
                  color: "var(--xl-text-muted)",
                  fontSize: 12,
                }}
              >
                拖入组件
              </div>
            )}
      </div>
    );
  }

  const Comp = def.render;
  if (!Comp) return null;
  const el = Comp({ node: resolved, props: resolved.props ?? {}, style: leafStyle(resolved, ring, parentDir) });
  if (!isValidElement(el)) return null;
  return cloneElement(el as ReactElement<any>, { key: node.id, ...handlers });
}
