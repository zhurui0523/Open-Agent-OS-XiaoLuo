"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { ProtoDoc, ProtoNode, ProtoPage, NodeStyle, LayoutSpec, Breakpoint } from "./core/types";
import { THEMES, getTheme, withAccent } from "./core/tokens";
import { readImageFile } from "./core/image";
import { ASSETS } from "./core/assets";
import { addMaster, countInstances, detachInstance, findMaster, instanceFrom, listMasters, removeMaster, updateMasterRoot } from "./core/masters";
import { PageCanvas } from "./renderer";
import { REGISTRY, PALETTE, Ico, isContainer, createNode } from "./registry";
import { findNode, findParent, updateNode, removeNode, insertInside, insertAfter, cloneWithNewIds, walk, moveNode, replaceNode, countNodes, uid } from "./core/tree";
import { hasOverride } from "./core/resolve";
import { migrateDoc } from "./core/migrate";
import { snapBox, guideTolerance } from "./core/snap";
import type { Box } from "./core/snap";
import { buildDoc, PAGE_TEMPLATES } from "./templates";
import type { PageTemplate } from "./templates";
import { BLOCKS, buildBlock } from "./blocks";
import { pageToHtml, docToHtml } from "./exporter";
import { blankPage, duplicatePage, insertPage, removePage } from "./core/pages";

const STORAGE_KEY = "xl-proto-p0-doc-v2";

/** 演示参数（page/sel/bp/debug）。SSR 时没有 window，返回空参数 */
function search(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function loadDoc(): ProtoDoc | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version === 3 && Array.isArray(parsed.pages) && parsed.pages.length) return parsed as ProtoDoc;
  } catch {
    /* 忽略损坏的本地存档 */
  }
  return null;
}

interface Patch {
  props?: Record<string, any>;
  style?: NodeStyle;
  layout?: LayoutSpec;
  name?: string;
  hidden?: boolean;
}

/* ---------------------------------------------------------------- 小控件 */

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 28 }}>
      <span style={{ fontSize: 11.5, color: "#6B7280", flex: "none" }}>{label}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>{children}</div>
    </div>
  );
}

const inputCss: CSSProperties = {
  width: 108,
  height: 26,
  padding: "0 8px",
  fontSize: 12,
  color: "#111827",
  background: "#fff",
  border: "1px solid #E5E7EB",
  borderRadius: 6,
  outline: "none",
};

function NumBox({ value, onChange, min = -999, max = 999, width = 108 }: { value?: number; onChange: (v: number | undefined) => void; min?: number; max?: number; width?: number }) {
  return (
    <input
      type="number"
      value={value ?? ""}
      min={min}
      max={max}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      style={{ ...inputCss, width }}
    />
  );
}

/** 常用值胶囊：点一下套用，省得反复敲数字 */
function Chips({ value, options, onPick, label }: { value?: number; options: number[]; onPick: (v: number) => void; label: string }) {
  return (
    <div style={{ display: "flex", gap: 4 }}>
      {options.map((o) => {
        const active = value === o;
        return (
          <button
            key={o}
            title={`${label} ${o}`}
            onClick={() => onPick(o)}
            style={{
              height: 22,
              minWidth: 26,
              padding: "0 5px",
              fontSize: 10.5,
              borderRadius: 5,
              border: active ? "1px solid #2563EB" : "1px solid #E5E7EB",
              background: active ? "#EFF6FF" : "#fff",
              color: active ? "#1D4ED8" : "#6B7280",
              cursor: "pointer",
            }}
          >
            {o}
          </button>
        );
      })}
    </div>
  );
}

function Select({ value, onChange, options, width = 108 }: { value?: string; onChange: (v: string) => void; options: { value: string; label: string }[]; width?: number }) {  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} style={{ ...inputCss, width }}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

const COLOR_OPTIONS = [
  { value: "text", label: "正文" },
  { value: "textMuted", label: "次要文字" },
  { value: "primary", label: "主色" },
  { value: "primaryText", label: "主色上的字" },
  { value: "primarySoft", label: "主色浅底" },
  { value: "bg", label: "页面底" },
  { value: "surface", label: "卡片底" },
  { value: "surfaceAlt", label: "浅底" },
  { value: "border", label: "描边" },
  { value: "success", label: "成功" },
  { value: "warning", label: "警告" },
  { value: "danger", label: "危险" },
];

/* ---------------------------------------------------------------- 主体 */

export interface EditorProps {
  /** 嵌入宿主时传项目 slug，存档交给 onSave */
  slug?: string;
  /** 起始文档（宿主从服务端读到的 v3 文档） */
  doc?: ProtoDoc;
  /** 自动保存（防抖 600ms）；不传则写 localStorage（独立演示模式） */
  onSave?: (doc: ProtoDoc) => void | Promise<void>;
  onSaved?: (doc: ProtoDoc) => void;
  projects?: string[];
  onSelectProject?: (slug: string) => void;
  onNewProject?: () => void;
  /** 嵌在宿主的 flex 容器里时用父高度（默认 100vh 适合独立页面） */
  fill?: boolean;
}

export function Editor({ slug, doc: initialDoc, onSave, onSaved, projects, onSelectProject, onNewProject, fill }: EditorProps = {}) {
  const [doc, setDoc] = useState<ProtoDoc>(() => initialDoc ?? loadDoc() ?? buildDoc());
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const saveTimer = useRef<number | null>(null);
  const docRef = useRef(doc);
  const saveCb = useRef(onSave);
  const savedCb = useRef(onSaved);
  useEffect(() => {
    saveCb.current = onSave;
    savedCb.current = onSaved;
  }, [onSave, onSaved]);
  const [past, setPast] = useState<ProtoDoc[]>([]);
  const [future, setFuture] = useState<ProtoDoc[]>([]);
  const [pageIndex, setPageIndex] = useState(() => {
    const q = Number(search().get("page") ?? 0);
    return Number.isFinite(q) && q >= 0 ? q : 0;
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [multi, setMulti] = useState<string[]>([]);
  const [paletteQ, setPaletteQ] = useState("");
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [bp, setBp] = useState<Breakpoint>(() => {
    const q = search().get("bp");
    return q === "tablet" || q === "mobile" ? q : "desktop";
  });
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [report, setReport] = useState<{ version: string; pages: number; nodes: number; title: string; notes: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const draggingNodeId = useRef<string | null>(null);
  /** 刚拖完的那一下 pointerup 会再触发 click，用它吃掉这次选中变更 */
  const didDrag = useRef(false);

  const page: ProtoPage = doc.pages[pageIndex] ?? doc.pages[0];
  const selectedIds = selectedId ? [selectedId, ...multi.filter((m) => m !== selectedId)] : [];
  const theme = withAccent(getTheme(doc.theme), doc.accent);
  const paletteQuery = paletteQ.trim().toLowerCase();
  const paletteGroups = PALETTE.map((g) => ({
    group: g.group,
    types: g.types.filter((t) => {
      if (!paletteQuery) return true;
      const label = REGISTRY[t]?.label ?? "";
      return label.toLowerCase().includes(paletteQuery) || t.toLowerCase().includes(paletteQuery);
    }),
  })).filter((g) => g.types.length);
  const totalComponents = PALETTE.reduce((n, g) => n + g.types.length, 0);
  const bpWidth = bp === "desktop" ? page.width : bp === "tablet" ? 834 : 390;
  const canvasPage: ProtoPage = { ...page, width: bpWidth };
  const selected = selectedId ? findNode(page.root, selectedId) : null;
  const parent = selectedId ? findParent(page.root, selectedId) : null;

  const commit = useCallback(
    (next: ProtoDoc, record = true) => {
      if (record) {
        setPast((p) => [...p.slice(-40), doc]);
        setFuture([]);
      }
      setDoc(next);
      docRef.current = next;
      if (saveCb.current) {
        setSaveState("dirty");
        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(async () => {
          setSaveState("saving");
          try {
            await saveCb.current?.(next);
            savedCb.current?.(next);
            setSaveState("saved");
          } catch {
            setSaveState("error");
          }
        }, 600);
        return;
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* 容量超限时静默 */
      }
    },
    [doc],
  );

  /** 卸载/切项目前把最后一次改动落盘，避免 600ms 防抖里丢内容 */
  useEffect(() => {
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (saveCb.current) void saveCb.current(docRef.current);
    };
  }, []);

  const patchPage = useCallback(
    (fn: (root: ProtoNode) => ProtoNode, record = true) => {
      const pages = doc.pages.map((p, i) => (i === pageIndex ? { ...p, root: fn(p.root) } : p));
      commit({ ...doc, pages }, record);
    },
    [doc, pageIndex, commit],
  );

  const patchNode = useCallback(
    (id: string, patch: Patch, record = true) => {
      patchPage(
        (root) =>
          updateNode(root, id, (node) => {
            const next: ProtoNode = {
              ...node,
              name: patch.name !== undefined ? patch.name : node.name,
              props: { ...node.props, ...(patch.props ?? {}) },
            };
            if (bp === "desktop") {
              next.hidden = patch.hidden !== undefined ? patch.hidden : node.hidden;
              next.style = { ...node.style, ...(patch.style ?? {}) };
              next.layout = { ...node.layout, ...(patch.layout ?? {}) };
            } else {
              const prev = node.bp?.[bp] ?? {};
              next.bp = {
                ...node.bp,
                [bp]: {
                  ...prev,
                  style: { ...(prev.style ?? {}), ...(patch.style ?? {}) },
                  layout: { ...(prev.layout ?? {}), ...(patch.layout ?? {}) },
                  hidden: patch.hidden !== undefined ? patch.hidden : prev.hidden,
                },
              };
            }
            return next;
          }),
        record,
      );
    },
    [patchPage, bp],
  );

  /** 拖拽开始时压一次栈，拖动过程中的连续写入不再入栈（一次拖拽 = 一步撤销） */
  const beginHistory = useCallback(() => {
    setPast((p) => [...p.slice(-40), doc]);
    setFuture([]);
  }, [doc]);

  const selectedDef = selected ? REGISTRY[selected.type] : null;

  /* ------------------------------------------------------- 拖拽落位 */

  const draggingType = useRef<string | null>(null);

  const insertNode = useCallback(
    (type: string, targetId: string | null) => {
      const node = createNode(type);
      patchPage((root) => {
        if (!targetId) return insertInside(root, root.id, node);
        const target = findNode(root, targetId);
        if (!target) return insertInside(root, root.id, node);
        if (isContainer(target.type)) return insertInside(root, target.id, node);
        return insertAfter(root, target.id, node);
      });
      setSelectedId(node.id);
      setToast(`已放入「${REGISTRY[type]?.label ?? type}」`);
    },
    [patchPage],
  );

  const insertBlock = useCallback(
    (blockId: string) => {
      const node = buildBlock(blockId);
      if (!node) return;
      patchPage((root) => {
        const target = selectedId ? findNode(root, selectedId) : null;
        if (target && isContainer(target.type)) return insertInside(root, target.id, node);
        return insertInside(root, root.id, node);
      });
      setSelectedId(node.id);
      setToast(`已插入区块「${BLOCKS.find((b) => b.id === blockId)?.label ?? blockId}」`);
    },
    [patchPage, selectedId],
  );

  const handleDrop = useCallback(
    (nodeId: string) => {
      const type = draggingType.current;
      const movingId = draggingNodeId.current;
      draggingType.current = null;
      draggingNodeId.current = null;
      setDropId(null);
      setHoverId(null);
      if (movingId) {
        patchPage((root) => moveNode(root, movingId, nodeId, isContainer));
        setSelectedId(movingId);
        return;
      }
      if (type) insertNode(type, nodeId);
    },
    [insertNode, patchPage],
  );

  const handleCanvasMiss = useCallback(() => {
    const type = draggingType.current;
    const movingId = draggingNodeId.current;
    draggingType.current = null;
    draggingNodeId.current = null;
    setDropId(null);
    setHoverId(null);
    if (movingId) {
      patchPage((root) => moveNode(root, movingId, root.id, isContainer));
      return;
    }
    if (type) insertNode(type, null);
  }, [insertNode, patchPage]);

  /* ------------------------------------------------------- 键盘 */

  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, multi, page.root.id]);

  /** 多选对齐 / 横向均布：把选中元素按画布坐标对齐 */
  const alignMulti = (kind: "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom" | "hdist") => {
    const ids = [selectedId, ...multi].filter((x): x is string => Boolean(x));
    if (ids.length < 2) return;
    const items = ids
      .map((id) => {
        const n = findNode(page.root, id);
        const o = nodeOrigin(id);
        if (!n || !o) return null;
        const abs = n.layout?.mode === "absolute";
        const box = abs
          ? { x: n.layout?.x ?? 0, y: n.layout?.y ?? 0, w: n.layout?.w ?? o.w, h: n.layout?.h ?? o.h }
          : { x: Math.round(o.x - o.px), y: Math.round(o.y - o.py), w: o.w, h: o.h };
        return { id, box, px: o.px, py: o.py };
      })
      .filter((x): x is { id: string; box: { x: number; y: number; w: number; h: number }; px: number; py: number } => Boolean(x));
    if (items.length < 2) return;
    const left = Math.min(...items.map((i) => i.box.x));
    const right = Math.max(...items.map((i) => i.box.x + i.box.w));
    const top = Math.min(...items.map((i) => i.box.y));
    const bottom = Math.max(...items.map((i) => i.box.y + i.box.h));
    const hc = (left + right) / 2;
    const vc = (top + bottom) / 2;
    const targets = new Map<string, { x: number; y: number }>();
    items.forEach((it) => {
      let x = it.box.x;
      let y = it.box.y;
      if (kind === "left") x = left;
      else if (kind === "right") x = right - it.box.w;
      else if (kind === "hcenter") x = hc - it.box.w / 2;
      else if (kind === "top") y = top;
      else if (kind === "bottom") y = bottom - it.box.h;
      else if (kind === "vcenter") y = vc - it.box.h / 2;
      targets.set(it.id, { x, y });
    });
    if (kind === "hdist") {
      const sorted = [...items].sort((a, b) => a.box.x - b.box.x);
      const total = sorted.reduce((sum, i) => sum + i.box.w, 0);
      const gap = (right - left - total) / (sorted.length - 1);
      let cursor = left;
      sorted.forEach((it) => {
        targets.set(it.id, { x: cursor, y: it.box.y });
        cursor += it.box.w + gap;
      });
    }
    beginHistory();
    patchPage(
      (root) =>
        items.reduce((tree, it) => {
          const t = targets.get(it.id)!;
          return updateNode(tree, it.id, (n) => ({
            ...n,
            layout: { mode: "absolute", x: Math.round(t.x - it.px), y: Math.round(t.y - it.py), w: Math.round(it.box.w), h: Math.round(it.box.h) },
          }));
        }, root),
      false,
    );
    setToast(kind === "hdist" ? "已横向均布" : "已对齐");
  };

  function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (!selectedId) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        const ids = [selectedId, ...multi].filter((id) => id !== page.root.id);
        if (!ids.length) return;
        e.preventDefault();
        if (ids.length === 1) {
          patchPage((root) => removeNode(root, ids[0]));
        } else {
          patchPage((root) => ids.reduce((tree, id) => removeNode(tree, id), root));
        }
        setSelectedId(null);
        setMulti([]);
      } else if (e.key === "Escape") {
        setSelectedId(parent?.id ?? null);
        setMulti([]);
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (selected?.layout?.mode === "absolute") {
          e.preventDefault();
          const d = (e.key === "ArrowUp" ? -1 : 1) * (e.shiftKey ? 10 : 1);
          patchNode(selectedId, { layout: { y: (selected.layout.y ?? 0) + d } });
        }
      }
  }

  /** 右键菜单：点别处只关菜单，不改变选中 */
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("[data-proto-menu]")) return;
      setMenu(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [menu]);

  useEffect(() => {
    setMenu(null);
    setMulti([]);
  }, [pageIndex]);

  useEffect(() => {
    if (typeof window !== "undefined" && search().has("debug")) {
      (window as any).__xlSel = selectedId ? [selectedId, ...multi] : [];
    }
  }, [selectedId, multi]);

  const undo = useCallback(() => {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1));
    setFuture([doc, ...future]);
    setDoc(prev);
  }, [past, future, doc]);

  const redo = useCallback(() => {
    if (!future.length) return;
    const next = future[0];
    setFuture(future.slice(1));
    setPast([...past, doc]);
    setDoc(next);
  }, [future, past, doc]);

  /* ------------------------------------------------------- 缩放 */

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [selRect, setSelRect] = useState<Box | null>(null);
  const [groupRects, setGroupRects] = useState<{ id: string; rect: Box }[]>([]);
  const [guides, setGuides] = useState<{ v: number[]; h: number[] } | null>(null);
  useEffect(() => {
    const calc = () => {
      const w = viewportRef.current?.clientWidth ?? 900;
      setScale(Math.min(1, Math.max(0.3, (w - 72) / bpWidth)));
    };
    calc();
    window.addEventListener("resize", calc);
    return () => window.removeEventListener("resize", calc);
  }, [bpWidth]);

  /* ------------------------------------------------------- 选区测量 */

  useEffect(() => {
    if (mode !== "edit" || !selectedId) {
      setSelRect(null);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const host = canvasRef.current;
      if (!host) return;
      const el = host.querySelector(`[data-id="${selectedId}"]`) as HTMLElement | null;
      if (!el) {
        setSelRect(null);
        return;
      }
      const hr = host.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) {
        setSelRect(null);
        return;
      }
      setSelRect({ x: (r.left - hr.left) / scale, y: (r.top - hr.top) / scale, w: r.width / scale, h: r.height / scale });
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedId, mode, scale, doc, pageIndex]);

  /** 多选成员的外框（不含主选中，主选中由 SelectionOverlay 画） */
  useEffect(() => {
    if (mode !== "edit" || !selectedId || multi.length === 0) {
      setGroupRects([]);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const host = canvasRef.current;
      if (!host) {
        setGroupRects([]);
        return;
      }
      const hr = host.getBoundingClientRect();
      const list: { id: string; rect: Box }[] = [];
      for (const id of multi) {
        if (id === selectedId) continue;
        const el = host.querySelector(`[data-id="${id}"]`) as HTMLElement | null;
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        list.push({ id, rect: { x: (r.left - hr.left) / scale, y: (r.top - hr.top) / scale, w: r.width / scale, h: r.height / scale } });
      }
      setGroupRects(list);
    });
    return () => cancelAnimationFrame(raf);
  }, [multi, selectedId, mode, scale, doc, pageIndex]);

  /* ------------------------------------------------------- 拖拽：内边距 / 移动 */

  const startPad = (side: "pt" | "pr" | "pb" | "pl", e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selected) return;
    beginHistory();
    const horizontal = side === "pl" || side === "pr";
    const start = horizontal ? e.clientX : e.clientY;
    const defaultsPad = REGISTRY[selected.type]?.defaults?.style?.padding ?? 0;
    const base =
      (selected.style as any)?.[side] ??
      (horizontal ? selected.style?.paddingX : selected.style?.paddingY) ??
      selected.style?.padding ??
      defaultsPad;
    const dir = side === "pt" || side === "pl" ? -1 : 1;
    const onMove = (ev: PointerEvent) => {
      const delta = ((horizontal ? ev.clientX : ev.clientY) - start) * dir;
      const value = Math.max(0, Math.round(base + delta / scale));
      patchNode(selected.id, { style: { [side]: value } }, false);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const nodeOrigin = (id: string): { x: number; y: number; w: number; h: number; px: number; py: number } | null => {
    const host = canvasRef.current;
    if (!host) return null;
    const parentNode = findParent(page.root, id);
    if (!parentNode) return null;
    const el = host.querySelector(`[data-id="${id}"]`) as HTMLElement | null;
    const pe = host.querySelector(`[data-id="${parentNode.id}"]`) as HTMLElement | null;
    if (!el || !pe) return null;
    const r = el.getBoundingClientRect();
    const pr = pe.getBoundingClientRect();
    const bl = parseFloat(getComputedStyle(pe).borderLeftWidth) || 0;
    const bt = parseFloat(getComputedStyle(pe).borderTopWidth) || 0;
    const hr = host.getBoundingClientRect();
    return {
      x: (r.left - pr.left - bl) / scale,
      y: (r.top - pr.top - bt) / scale,
      w: r.width / scale,
      h: r.height / scale,
      px: (pr.left - hr.left - bl) / scale,
      py: (pr.top - hr.top - bt) / scale,
    };
  };

  /** 指针下方最近的容器（排除正在拖的节点及其子孙），用于跨容器换父级 */
  const containerAt = (cx: number, cy: number, movingId: string): string | null => {
    const moving = findNode(page.root, movingId);
    const hit = document.elementsFromPoint(cx, cy);
    for (const el of hit) {
      const did = el.getAttribute?.("data-id");
      if (!did || did === movingId) continue;
      const node = findNode(page.root, did);
      if (!node || !isContainer(node.type)) continue;
      if (moving && findNode(moving, did)) continue; // 目标在自己身体里，跳过
      return did;
    }
    return null;
  };

  const startMove = (id: string, e: ReactPointerEvent) => {
    if (mode !== "edit" || e.button !== 0) return;
    if (id === page.root.id) return;
    const node = findNode(page.root, id);
    if (!node) return;
    // 不在 pointerdown 阶段 preventDefault：否则焦点留在检视器输入框，Delete 会被输入框吃掉
    e.stopPropagation();
    const inGroup = id === selectedId || multi.includes(id);
    if (!inGroup) {
      setSelectedId(id);
      if (multi.length) setMulti([]);
    }
    const host = canvasRef.current;
    if (!host) return;
    const el = host.querySelector(`[data-id="${id}"]`) as HTMLElement | null;
    const parentNode = findParent(page.root, id);
    if (!el || !parentNode) return;
    const er = el.getBoundingClientRect();
    const grabX = e.clientX - er.left;
    const grabY = e.clientY - er.top;
    const origin = nodeOrigin(id);
    const pe = host.querySelector(`[data-id="${parentNode.id}"]`) as HTMLElement | null;
    if (!origin || !pe) return;

    /* 成组拖动：主选中 + 多选里所有顶层成员（被另一个选中节点包住的子节点不重复移动） */
    const candidateIds = inGroup ? [selectedId, ...multi].filter((x): x is string => Boolean(x)) : [id];
    const topIds = candidateIds.filter((x) => {
      const n = findNode(page.root, x);
      if (!n) return false;
      return !candidateIds.some((y) => {
        if (y === x) return false;
        const ny = findNode(page.root, y);
        return Boolean(ny && findNode(ny, x));
      });
    });
    const movingIds = topIds.includes(id) ? topIds : [id];
    const members = movingIds
      .map((mid) => {
        const mn = findNode(page.root, mid);
        const mo = nodeOrigin(mid);
        if (!mn || !mo) return null;
        const mAbs = mn.layout?.mode === "absolute";
        return {
          id: mid,
          already: mAbs,
          ox: mAbs ? mn.layout?.x ?? 0 : mo.x,
          oy: mAbs ? mn.layout?.y ?? 0 : mo.y,
          w: mn.layout?.w ?? mo.w,
          h: mn.layout?.h ?? mo.h,
        };
      })
      .filter((m): m is { id: string; already: boolean; ox: number; oy: number; w: number; h: number } => Boolean(m));
    if (!members.length) return;
    const primary = members.find((m) => m.id === id) ?? members[0];

    const already = primary.already;
    const ox = primary.ox;
    const oy = primary.oy;
    const boxW = primary.w;
    const boxH = primary.h;
    const sx = e.clientX;
    const sy = e.clientY;

    /* 吸附参照：同父容器的兄弟盒子，坐标同样是「父容器内」 */
    const pr = pe.getBoundingClientRect();
    const bl = parseFloat(getComputedStyle(pe).borderLeftWidth) || 0;
    const bt = parseFloat(getComputedStyle(pe).borderTopWidth) || 0;
    const targets: Box[] = [];
    parentNode.children?.forEach((c) => {
      if (c.id === id || c.hidden) return;
      const e2 = host.querySelector(`[data-id="${c.id}"]`) as HTMLElement | null;
      if (!e2) return;
      const r2 = e2.getBoundingClientRect();
      targets.push({
        x: (r2.left - pr.left - bl) / scale,
        y: (r2.top - pr.top - bt) / scale,
        w: r2.width / scale,
        h: r2.height / scale,
      });
    });

    let active = false;
    let dropTarget: string | null = null;
    const activate = () => {
      if (active) return;
      active = true;
      beginHistory();
      const converts = members.filter((m) => !m.already);
      if (converts.length) {
        patchPage(
          (root) =>
            converts.reduce(
              (tree, m) =>
                updateNode(tree, m.id, (n) => ({
                  ...n,
                  layout: { ...n.layout, mode: "absolute", x: Math.round(m.ox), y: Math.round(m.oy), w: Math.round(m.w), h: Math.round(m.h) },
                })),
              root,
            ),
          false,
        );
      }
    };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!active && Math.hypot(dx, dy) < 4) return;
      activate();
      const nx = ox + dx / scale;
      const ny = oy + dy / scale;
      const res = snapBox({ x: nx, y: ny, w: boxW, h: boxH }, targets, guideTolerance(scale));
      setGuides({ v: res.v.map((v) => v + origin.px), h: res.h.map((v) => v + origin.py) });
      const deltaX = res.x - ox;
      const deltaY = res.y - oy;
      patchPage(
        (root) =>
          members.reduce(
            (tree, m) =>
              updateNode(tree, m.id, (n) => ({
                ...n,
                layout: {
                  ...n.layout,
                  mode: "absolute",
                  x: Math.round(m.ox + deltaX),
                  y: Math.round(m.oy + deltaY),
                  ...(m.already ? {} : { w: Math.round(m.w), h: Math.round(m.h) }),
                },
              })),
            root,
          ),
        false,
      );

      if (members.length === 1) {
        const cand = containerAt(ev.clientX, ev.clientY, id);
        dropTarget = cand && cand !== parentNode.id ? cand : null;
        setDropId(dropTarget);
      }
    };
    const onUp = (ev: PointerEvent) => {
      setGuides(null);
      setDropId(null);
      if (active && dropTarget && members.length === 1) {
        const te = host.querySelector(`[data-id="${dropTarget}"]`) as HTMLElement | null;
        if (te) {
          const tr = te.getBoundingClientRect();
          const tbl = parseFloat(getComputedStyle(te).borderLeftWidth) || 0;
          const tbt = parseFloat(getComputedStyle(te).borderTopWidth) || 0;
          const nx = (ev.clientX - grabX - tr.left - tbl) / scale;
          const ny = (ev.clientY - grabY - tr.top - tbt) / scale;
          const targetId = dropTarget;
          patchPage((root) => {
            const moved = moveNode(root, id, targetId, isContainer);
            return updateNode(moved, id, (n) => ({
              ...n,
              layout: { ...n.layout, mode: "absolute", x: Math.round(nx), y: Math.round(ny), w: Math.round(boxW), h: Math.round(boxH) },
            }));
          });
          const targetNode = findNode(page.root, targetId);
          setToast(`已移到「${REGISTRY[targetNode?.type ?? ""]?.label ?? "容器"}」`);
        }
      } else if (active) {
        setToast(members.length > 1 ? `已一起移动 ${members.length} 个元素` : "已自由摆放，可在检视器用 X/Y 精调");
      }
      if (active) {
        didDrag.current = true;
        window.setTimeout(() => (didDrag.current = false), 60);
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** 右下角拖拽改宽高：第一次拖动同一个节点时自动转自由摆放 */
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selected || !selRect) return;
    const id = selected.id;
    const origin = nodeOrigin(id);
    if (!origin) return;
    beginHistory();
    const startW = origin.w;
    const startH = origin.h;
    const baseX = selected.layout?.mode === "absolute" ? selected.layout?.x ?? Math.round(origin.x) : Math.round(origin.x);
    const baseY = selected.layout?.mode === "absolute" ? selected.layout?.y ?? Math.round(origin.y) : Math.round(origin.y);
    const sx = e.clientX;
    const sy = e.clientY;
    if (selected.layout?.mode !== "absolute") {
      patchNode(id, { layout: { mode: "absolute", x: baseX, y: baseY, w: Math.round(startW), h: Math.round(startH) } }, false);
    }
    const onMove = (ev: PointerEvent) => {
      const w = Math.max(24, Math.round(startW + (ev.clientX - sx) / scale));
      const h = Math.max(16, Math.round(startH + (ev.clientY - sy) / scale));
      patchNode(id, { layout: { mode: "absolute", x: baseX, y: baseY, w, h } }, false);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** 还原排布：清掉自由摆放的坐标与尺寸，回到父容器的自动排布 */
  const resetLayout = (targetId?: string) => {
    const id = targetId ?? selected?.id;
    if (!id) return;
    patchPage((root) =>
      updateNode(root, id, (node) => {
        const layout: LayoutSpec = { ...(node.layout ?? {}) };
        delete layout.mode;
        delete layout.x;
        delete layout.y;
        delete layout.w;
        delete layout.h;
        return { ...node, layout };
      }),
    );
    setToast("已还原为自动排布");
  };

  const doDuplicate = (targetId?: string) => {
    const id = targetId ?? selected?.id;
    if (!id) return;
    const node = findNode(page.root, id);
    if (!node) return;
    const copy = cloneWithNewIds(node);
    patchPage((root) => insertAfter(root, id, copy));
    setSelectedId(copy.id);
  };

  const doRemove = (targetId?: string) => {
    const ids = (!targetId && multi.length ? [selectedId, ...multi] : [targetId ?? selected?.id]).filter(
      (x): x is string => Boolean(x),
    );
    const id = ids[0];
    if (!id) return;
    const node = findNode(page.root, id);
    if (!node) return;
    const p = findParent(page.root, id);
    if (!p) return;
    if (ids.length > 1) {
      patchPage((root) => ids.reduce((tree, x) => removeNode(tree, x), root));
      setToast(`已删除 ${ids.length} 个元素`);
    } else {
      patchPage((root) => removeNode(root, id));
    }
    setSelectedId(p.id);
    setMulti([]);
  };

  const doMove = (dir: -1 | 1, targetId?: string) => {
    const id = targetId ?? selected?.id;
    if (!id) return;
    const node = findNode(page.root, id);
    const p = findParent(page.root, id);
    if (!node || !p?.children) return;
    const idx = p.children.findIndex((c) => c.id === id);
    const to = idx + dir;
    if (to < 0 || to >= p.children.length) return;
    patchPage((root) =>
      updateNode(root, p.id, (n) => {
        const kids = [...(n.children ?? [])];
        const [item] = kids.splice(idx, 1);
        kids.splice(to, 0, item);
        return { ...n, children: kids };
      }),
    );
  };

  /** 右键菜单「自由摆放」：原地转成 absolute，坐标沿用当前渲染位置 */
  const freeById = (id: string) => {
    const node = findNode(page.root, id);
    const origin = nodeOrigin(id);
    if (!node || !origin) return;
    if (node.layout?.mode === "absolute") return;
    patchNode(id, { layout: { mode: "absolute", x: Math.round(origin.x), y: Math.round(origin.y), w: Math.round(origin.w), h: Math.round(origin.h) } });
    setToast("已切到自由摆放");
  };

  /** 包一层：把选中节点塞进一个新的横向容器，方便整体挪动/统一间距 */
  const doWrap = () => {
    if (!selected) return;
    const wrapper = createNode("stack");
    wrapper.name = "组合";
    wrapper.style = { gap: 12, padding: 10, bg: "surfaceAlt", radius: 12 };
    wrapper.layout = { mode: "stack", direction: "row", align: "center", justify: "start" };
    wrapper.children = [selected];
    patchPage((root) => replaceNode(root, selected.id, wrapper));
    setSelectedId(wrapper.id);
    setToast("已包一层组合容器");
  };

  /* ------------------------------------------------------- 母版 / 实例 */

  const masters = listMasters(doc);

  const doSaveMaster = () => {
    if (!selected) return;
    const base = selected.name || REGISTRY[selected.type]?.label || "组件";
    const name = window.prompt("母版名称", `${base} 母版`);
    if (!name || !name.trim()) return;
    const { doc: next, master } = addMaster(doc, selected, name.trim());
    commit(next, false);
    setToast(`已存为母版「${master.name}」，可从左侧拖出实例`);
  };

  const insertInstance = (masterId: string) => {
    const master = findMaster(doc, masterId);
    if (!master) return;
    const node = instanceFrom(master);
    patchPage((root) => {
      const target = selectedId ? findNode(root, selectedId) : null;
      if (target && isContainer(target.type)) return insertInside(root, target.id, node);
      return insertInside(root, root.id, node);
    });
    setSelectedId(node.id);
    setToast(`已放入实例「${master.name}」`);
  };

  const doUpdateMaster = (masterId: string) => {
    if (!selected) return;
    commit(updateMasterRoot(doc, masterId, selected), false);
    setToast("已用选中节点覆盖母版，所有实例同步更新");
  };

  const doDeleteMaster = (masterId: string) => {
    const m = findMaster(doc, masterId);
    if (!m) return;
    const used = countInstances(doc, masterId);
    if (used > 0 && !window.confirm(`「${m.name}」还有 ${used} 个实例，删除后实例会变成空框。继续？`)) return;
    commit(removeMaster(doc, masterId), false);
    setToast(`已删除母版「${m.name}」`);
  };

  const doDetach = () => {
    if (!selected || selected.type !== "instance") return;
    commit(detachInstance(doc, selected.id), false);
    setSelectedId(null);
    setToast("已解除母版，当前这份变成可自由编辑的副本");
  };

  const clearOverride = () => {
    if (!selected || bp === "desktop") return;
    patchPage((root) =>
      updateNode(root, selected.id, (node) => {
        const nextBp = { ...(node.bp ?? {}) };
        delete nextBp[bp];
        return { ...node, bp: nextBp };
      }),
    );
    setToast("已清除本断点覆盖");
  };

  const importFile = async (file: File) => {
    let raw: any;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      setToast("JSON 解析失败");
      return;
    }
    const version = raw?.version === 3 ? "v3" : raw?.version === 2 ? "v2" : "未知";
    const loaded = migrateDoc(raw);
    let nodes = 0;
    loaded.pages.forEach((p) => (nodes += Math.max(0, countNodes(p.root) - 1)));
    const notes: string[] = [];
    if (version === "v2") notes.push("扁平 blocks 已拆成容器树；frame 转为绝对定位");
    if (version === "未知") notes.push("版本号缺失，按 v2 规则尝试迁移");
    if (!loaded.pages.length) notes.push("没有读到页面，文件结构可能不是原型存档");
    commit({ ...loaded, theme: loaded.theme && THEMES[loaded.theme] ? loaded.theme : doc.theme });
    setPageIndex(0);
    setSelectedId(null);
    setBp("desktop");
    setReport({ version, pages: loaded.pages.length, nodes, title: loaded.title, notes });
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "prototype.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const exportHtml = () => {
    const html = pageToHtml(doc, pageIndex);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${page.name || "page"}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
    setToast(`已导出 ${page.name}.html（${Math.round(html.length / 1024)} KB）`);
  };

  const exportAllHtml = () => {
    const html = docToHtml(doc);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${doc.title || "prototype"}-全部页.html`;
    a.click();
    URL.revokeObjectURL(a.href);
    setToast(`已导出 ${doc.pages.length} 页（${Math.round(html.length / 1024)} KB）`);
  };

  const addPage = (kind: "blank" | "dup") => {
    const next = kind === "blank" ? blankPage(`页面 ${doc.pages.length + 1}`) : duplicatePage(page);
    commit(insertPage(doc, next, pageIndex));
    setPageIndex(pageIndex + 1);
    setSelectedId(null);
    setToast(kind === "blank" ? "已新建空白页" : "已复制当前页");
  };

  const delPage = () => {
    if (doc.pages.length <= 1) {
      setToast("至少保留一页");
      return;
    }
    if (!confirm(`删除「${page.name}」？这一页的节点会一起删掉。`)) return;
    const next = removePage(doc, pageIndex);
    if (!next) return;
    commit(next);
    setPageIndex(Math.max(0, pageIndex - 1));
    setSelectedId(null);
    setToast(`已删除「${page.name}」`);
  };

  /** 套模板：替换当前页，或在当前页之后新开一页 */
  const applyTemplate = (t: PageTemplate, mode: "replace" | "new") => {
    if (mode === "replace") {
      if (!confirm(`用「${t.label}」替换当前页「${page.name}」？\n当前页内容会被覆盖（可撤销）。`)) return;
      commit({
        ...doc,
        pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, name: t.label, width: t.width, height: t.height, root: t.build() } : p)),
      });
      setSelectedId(null);
      setToast(`已套用模板「${t.label}」`);
    } else {
      const created: ProtoPage = { id: uid("p"), name: t.label, width: t.width, height: t.height, root: t.build() };
      const pages = [...doc.pages];
      pages.splice(pageIndex + 1, 0, created);
      commit({ ...doc, pages });
      setPageIndex(pageIndex + 1);
      setSelectedId(null);
      setToast(`已新开「${t.label}」`);
    }
    setTemplateOpen(false);
  };

  const resetDoc = () => {
    if (!confirm("重置为模板示例？当前修改会丢失。")) return;
    commit(buildDoc());
    setSelectedId(null);
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);

  const nodeCount = useMemo(() => {
    let c = 0;
    walk(page.root, () => (c += 1));
    return c;
  }, [page.root]);

  // 供自动化/联调读取当前文档（仅在带 ?debug=1 时挂载）
  useEffect(() => {
    if (search().has("debug")) {
      (window as any).__xlDoc = doc;
    }
  }, [doc]);

  // 便于演示/深链：?sel=button 自动选中该类型第一个节点
  useEffect(() => {
    const want = search().get("sel");
    if (!want) return;
    let hit: string | null = null;
    walk(page.root, (n) => {
      if (!hit && n.type === want) hit = n.id;
    });
    if (hit) setSelectedId(hit);
  }, []);

  /* ------------------------------------------------------- 渲染 */

  const canvasWidth = bpWidth * scale;

  return (
    <div style={{ height: fill ? "100%" : "100vh", minHeight: 0, display: "flex", flexDirection: "column", background: "#F3F4F8", fontFamily: "var(--xl-font, system-ui)" }}>
      {/* 顶栏 */}
      <header style={{ height: 52, flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "0 12px", background: "#fff", borderBottom: "1px solid #E5E7EB", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13, color: "#111827", flex: "none", whiteSpace: "nowrap" }}>
          <Ico name="spark" size={17} color="#165DFF" />
          小逻原型工坊
        </div>
        {projects && projects.length > 0 && onSelectProject ? (
          <select
            value={slug ?? projects[0]}
            onChange={(e) => onSelectProject(e.target.value)}
            title="切换原型项目（prototypes/<slug>）"
            style={{ ...inputCss, width: 136, height: 28, fontSize: 12, flex: "none" }}
          >
            {projects.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        ) : null}
        {onNewProject ? (
          <button onClick={onNewProject} style={{ ...btn(false), height: 28, fontSize: 11.5, flex: "none" }} title="新建一个原型项目">
            新建
          </button>
        ) : null}
        <div style={{ display: "flex", gap: 4, marginLeft: 6, flex: 1, minWidth: 0, overflowX: "auto", scrollbarWidth: "none" }}>
          {doc.pages.map((p, i) => (
            <button
              key={p.id}
              onClick={() => {
                setPageIndex(i);
                setSelectedId(null);
              }}
              style={{
                border: "none",
                cursor: "pointer",
                height: 27,
                padding: "0 9px",
                borderRadius: 6,
                fontSize: 12,
                whiteSpace: "nowrap",
                flex: "none",
                background: i === pageIndex ? "#111827" : "#F3F4F6",
                color: i === pageIndex ? "#fff" : "#4B5563",
              }}
            >
              {p.name}
            </button>
          ))}
        </div>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, flex: "none", whiteSpace: "nowrap" }}>
          {onSave ? (
            <span title="自动保存到 prototypes/<slug>/prototype.json" style={{ fontSize: 10.5, color: saveState === "error" ? "#B91C1C" : saveState === "saved" ? "#15803D" : "#B45309", padding: "0 2px" }}>
              {saveState === "saved" ? "已保存" : saveState === "saving" ? "保存中…" : saveState === "error" ? "保存失败" : "未保存"}
            </span>
          ) : null}
          <div style={{ display: "flex", gap: 2, background: "#F3F4F6", borderRadius: 6, padding: 2 }}>
            {([["desktop", "桌面"], ["tablet", "平板"], ["mobile", "手机"]] as [Breakpoint, string][]).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setBp(k)}
                title={k === "desktop" ? "基准样式" : `改动只作用于${label}`}
                style={{
                  height: 24,
                  padding: "0 9px",
                  border: "none",
                  borderRadius: 4,
                  fontSize: 11.5,
                  cursor: "pointer",
                  background: bp === k ? "#111827" : "transparent",
                  color: bp === k ? "#fff" : "#4B5563",
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <select
            value={doc.theme}
            title={theme.vibe}
            onChange={(e) => {
              commit({ ...doc, theme: e.target.value });
              const next = getTheme(e.target.value);
              setToast(`已切到「${next.name}」：${next.vibe ?? ""}`);
            }}
            style={{ ...inputCss, width: 104, height: 28, fontSize: 12.5 }}
          >
            {Object.values(THEMES).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <span
            title={`${theme.name} · ${theme.vibe ?? ""}`}
            style={{ width: 24, height: 24, borderRadius: `${theme.radius.md}px`, background: theme.pageBg ?? theme.color.bg, border: `1px solid ${theme.color.border}`, boxShadow: theme.shadow.sm, flex: "none" }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: 4 }} title="自定义主色（只改主色系列）">
            <input
              type="color"
              value={doc.accent || theme.color.primary}
              onChange={(e) => commit({ ...doc, accent: e.target.value })}
              style={{ width: 26, height: 26, padding: 0, border: "1px solid #E5E7EB", borderRadius: 6, background: "#fff", cursor: "pointer" }}
            />
            {doc.accent ? (
              <button onClick={() => commit({ ...doc, accent: undefined })} style={{ ...btn(false), height: 24, padding: "0 6px", fontSize: 10.5 }} title="回到主题默认主色">
                默认
              </button>
            ) : null}
          </div>
          <button onClick={undo} disabled={!past.length} title="撤销 (⌘Z)" style={btn(!past.length)}>
            撤销
          </button>
          <button onClick={redo} disabled={!future.length} title="重做" style={btn(!future.length)}>
            重做
          </button>
          <button onClick={() => setMode(mode === "edit" ? "preview" : "edit")} style={btn(false)}>
            {mode === "edit" ? "预览" : "退出预览"}
          </button>
          <button onClick={() => setTemplateOpen(true)} style={btn(false)} title="从 10 套整页模板里挑一套">
            模板
          </button>
          <button onClick={() => fileRef.current?.click()} style={btn(false)} title="导入 prototype.json（v2/v3 均可）">
            导入
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importFile(f);
              e.target.value = "";
            }}
          />
          <button onClick={exportJson} style={btn(false)} title="导出 prototype.json 存档">
            存档
          </button>
          <button onClick={exportHtml} style={btn(false)} title="当前页直出静态 HTML">
            HTML
          </button>
          <button onClick={exportAllHtml} style={btn(false)} title="全部页面导成一个文件">
            全部页
          </button>
          <button onClick={resetDoc} style={btn(false)}>
            重置
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {/* 左：组件库 + 大纲 */}
        {mode === "edit" && (
          <aside style={{ width: 280, flex: "none", background: "#fff", borderRight: "1px solid #E5E7EB", overflowY: "auto", overflowX: "hidden", padding: "12px 12px 24px" }}>
            <SectionTitle text="区块库" hint="点一下插进选中的容器" />
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
              {BLOCKS.map((b) => (
                <div
                  key={b.id}
                  onClick={() => insertBlock(b.id)}
                  title={b.hint}
                  style={{
                    padding: "8px 10px",
                    border: "1px solid #E5E7EB",
                    borderRadius: 8,
                    background: "#FAFAFB",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ fontSize: 12.5, color: "#111827", fontWeight: 500 }}>{b.label}</div>
                  <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 2 }}>{b.hint}</div>
                </div>
              ))}
            </div>
            <SectionTitle text="母版" hint={masters.length ? `${masters.length} 个 · 点一下放实例` : "选中容器后可存为母版"} />
            <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 16 }}>
              {masters.length === 0 ? (
                <div style={{ fontSize: 11, color: "#9CA3AF", lineHeight: 1.7, padding: "2px 2px" }}>
                  把常复用的卡片、按钮组选中，右侧「存为母版」；之后从这拖出来，改母版全站跟着变。
                </div>
              ) : (
                masters.map((m) => (
                  <div
                    key={m.id}
                    style={{ display: "flex", alignItems: "center", gap: 4, padding: "6px 6px 6px 9px", border: "1px solid #EEF0F4", borderRadius: 8, background: "#FAFBFC" }}
                  >
                    <div onClick={() => insertInstance(m.id)} title="点一下在当前容器里放一个实例" style={{ flex: 1, minWidth: 0, cursor: "pointer" }}>
                      <div style={{ fontSize: 12, fontWeight: 500, color: "#111827", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</div>
                      <div style={{ fontSize: 10, color: "#9CA3AF", marginTop: 1 }}>{countInstances(doc, m.id)} 处使用</div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        doUpdateMaster(m.id);
                      }}
                      disabled={!selected}
                      title="用当前选中的节点覆盖这个母版"
                      style={{ ...btn(!selected), height: 22, padding: "0 5px", fontSize: 10 }}
                    >
                      更新
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        doDeleteMaster(m.id);
                      }}
                      title="删除母版"
                      style={{ ...btn(false), height: 22, padding: "0 5px", fontSize: 10, color: "#B91C1C" }}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>

            <SectionTitle text={`组件库 · ${totalComponents}`} hint="拖到画布任意容器内" />
            <div style={{ position: "relative", margin: "2px 0 8px" }}>
              <span style={{ position: "absolute", left: 8, top: 8, color: "#9CA3AF", display: "flex" }}>
                <Ico name="search" size={13} />
              </span>
              <input
                value={paletteQ}
                onChange={(e) => setPaletteQ(e.target.value)}
                placeholder="搜索组件：按钮 / 表格 / 优惠券"
                style={{ width: "100%", height: 30, padding: "0 8px 0 27px", fontSize: 11.5, border: "1px solid #E5E7EB", borderRadius: 7, background: "#FAFBFC", color: "#374151", outline: "none", boxSizing: "border-box" }}
              />
            </div>
            {paletteGroups.map((group) => (
              <div key={group.group} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, color: "#9CA3AF", margin: "8px 2px 6px" }}>{group.group} · {group.types.length}</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  {group.types.map((type) => {
                    const def = REGISTRY[type];
                    return (
                      <div
                        key={type}
                        draggable
                        onDragStart={(e) => {
                          draggingType.current = type;
                          e.dataTransfer.effectAllowed = "copy";
                          e.dataTransfer.setData("text/plain", type);
                        }}
                        onDragEnd={() => {
                          draggingType.current = null;
                          setDropId(null);
                        }}
                        onClick={() => insertNode(type, selectedId ?? page.root.id)}
                        title={def.hint}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          minWidth: 0,
                          padding: "8px 8px",
                          borderRadius: 8,
                          border: "1px solid #EEF0F4",
                          background: "#FAFBFC",
                          cursor: "grab",
                          fontSize: 11.5,
                          color: "#374151",
                          userSelect: "none",
                        }}
                      >
                        <Ico name={def.icon ?? "square"} size={14} color="#6B7280" />
                        <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{def.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {paletteGroups.length === 0 ? (
              <div style={{ padding: "18px 8px", fontSize: 11.5, color: "#9CA3AF", textAlign: "center" }}>没有匹配的组件</div>
            ) : null}

            <SectionTitle text="大纲" hint={`${nodeCount} 个节点`} />
            <div style={{ marginTop: 6, border: "1px solid #EEF0F4", borderRadius: 8, overflow: "hidden" }}>
              <Outline node={page.root} depth={0} selectedId={selectedId} onSelect={setSelectedId} onDragNode={(id) => (draggingNodeId.current = id || null)} />
            </div>
          </aside>
        )}

        {/* 中：画布 */}
        <main
          ref={viewportRef}
          style={{ flex: 1, minWidth: 0, overflow: "auto", padding: 36, display: "flex", justifyContent: "center", alignItems: "flex-start" }}
          onClick={() => setSelectedId(null)}
        >
          <div style={{ width: canvasWidth }}>
            <div
              style={{
                width: canvasWidth,
                height: page.height * scale,
                overflow: "hidden",
                borderRadius: 8,
                boxShadow: "0 8px 30px rgba(17,24,39,.10)",
                background: "var(--xl-bg)",
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleCanvasMiss();
              }}
            >
              <div ref={canvasRef} style={{ position: "relative", transform: `scale(${scale})`, transformOrigin: "top left", width: bpWidth }}>
                <PageCanvas
                  page={canvasPage}
                  theme={theme}
                  mode={mode}
                  bp={bp}
                  selectedId={selectedId}
                  selectedIds={multi}
                  hoverId={hoverId}
                  dropId={dropId}
                  onSelect={(id, ev) => {
                    if (didDrag.current) {
                      didDrag.current = false;
                      return;
                    }
                    if (!id) {
                      setSelectedId(null);
                      setMulti([]);
                      return;
                    }
                    if (ev?.shiftKey) {
                      if (id === selectedId) {
                        if (multi.length) {
                          setSelectedId(multi[0]);
                          setMulti(multi.slice(1));
                        }
                        return;
                      }
                      setMulti((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
                      return;
                    }
                    setSelectedId(id);
                    setMulti([]);
                  }}
                  onHover={setHoverId}
                  onDropNode={handleDrop}
                  onMoveStart={startMove}
                  onNodeContext={(nid, ev) => {
                    const host = canvasRef.current;
                    if (!host) return;
                    const hr = host.getBoundingClientRect();
                    setSelectedId(nid);
                    setMenu({ id: nid, x: (ev.clientX - hr.left) / scale, y: (ev.clientY - hr.top) / scale });
                  }}
                  masters={doc.masters}
                />
                {mode === "edit" && selected && selRect ? (
                  <SelectionOverlay
                    rect={selRect}
                    node={selected}
                    guides={guides}
                    onPadStart={startPad}
                    onResizeStart={startResize}
                    onDuplicate={doDuplicate}
                    onRemove={doRemove}
                    canRemove={selected.id !== page.root.id}
                  />
                ) : null}
                {mode === "edit"
                  ? groupRects.map((g) => (
                      <div
                        key={g.id}
                        style={{
                          position: "absolute",
                          left: g.rect.x,
                          top: g.rect.y,
                          width: g.rect.w,
                          height: g.rect.h,
                          border: "1px solid rgba(99,102,241,.75)",
                          borderRadius: 4,
                          background: "rgba(99,102,241,.05)",
                          pointerEvents: "none",
                          zIndex: 2,
                        }}
                      />
                    ))
                  : null}
                {mode === "edit" && guides ? (
                  <>
                    {guides.v.map((x, i) => (
                      <div key={`v${i}`} style={{ position: "absolute", left: x, top: 0, bottom: 0, width: 1, background: "#F43F5E", opacity: 0.85, pointerEvents: "none" }} />
                    ))}
                    {guides.h.map((y, i) => (
                      <div key={`h${i}`} style={{ position: "absolute", top: y, left: 0, right: 0, height: 1, background: "#F43F5E", opacity: 0.85, pointerEvents: "none" }} />
                    ))}
                  </>
                ) : null}
                {mode === "edit" && menu
                  ? (() => {
                      const mn = findNode(page.root, menu.id);
                      if (!mn) return null;
                      const def = REGISTRY[mn.type];
                      const isAbs = mn.layout?.mode === "absolute";
                      const canEdit = mn.id !== page.root.id;
                      const left = Math.min(menu.x, bpWidth - 170);
                      const top = Math.min(menu.y, page.height - (canEdit ? 236 : 40));
                      const item: CSSProperties = {
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        border: "none",
                        background: "transparent",
                        padding: "6px 9px",
                        borderRadius: 5,
                        fontSize: 12,
                        color: "#111827",
                        cursor: "pointer",
                      };
                      const row = (label: string, onClick: () => void, color?: string) => (
                        <button
                          key={label}
                          onClick={() => {
                            onClick();
                            setMenu(null);
                          }}
                          style={{ ...item, color: color ?? item.color }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = "#F3F4F6")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                        >
                          {label}
                        </button>
                      );
                      return (
                        <div
                          data-proto-menu="1"
                          style={{
                            position: "absolute",
                            left: Math.max(4, left),
                            top: Math.max(4, top),
                            width: 166,
                            padding: 4,
                            background: "#fff",
                            border: "1px solid rgba(17,24,39,.14)",
                            borderRadius: 8,
                            boxShadow: "0 10px 28px rgba(17,24,39,.18)",
                            zIndex: 5,
                            pointerEvents: "auto",
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onContextMenu={(e) => e.preventDefault()}
                        >
                          <div style={{ padding: "5px 9px 6px", borderBottom: "1px solid #F3F4F6", marginBottom: 3 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: "#111827", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {mn.name || def?.label || mn.type}
                            </div>
                            <div style={{ fontSize: 10, color: "#9CA3AF" }}>{def?.label ?? mn.type}</div>
                          </div>
                          {canEdit && !isAbs ? row("自由摆放（可任意拖动）", () => freeById(menu.id)) : null}
                          {canEdit && isAbs ? row("还原为自动排布", () => resetLayout(menu.id)) : null}
                          {canEdit ? row("上移一层", () => doMove(-1, menu.id)) : null}
                          {canEdit ? row("下移一层", () => doMove(1, menu.id)) : null}
                          {canEdit ? row("复制一个", () => doDuplicate(menu.id)) : null}
                          {canEdit ? row("删除", () => doRemove(menu.id), "#B91C1C") : null}
                        </div>
                      );
                    })()
                  : null}
              </div>
            </div>
            <div style={{ marginTop: 10, fontSize: 11, color: "#9CA3AF", textAlign: "center" }}>
              {bpWidth} × {page.height} · 缩放 {Math.round(scale * 100)}%
              {bp !== "desktop" ? ` · ${bp === "tablet" ? "平板 834" : "手机 390"} 断点` : ""}
            </div>
          </div>
        </main>

        {/* 右：检视器 */}
        {mode === "edit" && (
          <aside style={{ width: 288, flex: "none", background: "#fff", borderLeft: "1px solid #E5E7EB", overflow: "auto", padding: "12px 14px 40px" }}>
            {selected && selectedDef ? (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                  <Ico name={selectedDef.icon ?? "square"} size={15} color="#165DFF" />
                  <span style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{selectedDef.label}</span>
                  <span style={{ marginLeft: "auto", fontSize: 10.5, color: "#9CA3AF" }}>{selected.type}</span>
                </div>

                {multi.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "6px 8px", marginBottom: 10, background: "#EEF2FF", border: "1px solid #C7D2FE", borderRadius: 6, fontSize: 11, color: "#3730A3" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ flex: 1 }}>同时选中 {multi.length + 1} 个，拖动或 Delete 会一起生效</span>
                      <button onClick={() => setMulti([])} style={{ ...btn(false), height: 20, padding: "0 6px", fontSize: 10 }}>
                        只留当前
                      </button>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {(
                        [
                          ["left", "左对齐"],
                          ["hcenter", "水平居中"],
                          ["right", "右对齐"],
                          ["top", "顶对齐"],
                          ["vcenter", "垂直居中"],
                          ["bottom", "底对齐"],
                          ["hdist", "横向均布"],
                        ] as const
                      ).map(([kind, label]) => (
                        <button key={kind} onClick={() => alignMulti(kind)} style={{ ...btn(false), height: 22, padding: "0 7px", fontSize: 10 }}>
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {bp !== "desktop" ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 8px", marginBottom: 10, background: "#EFF6FF", border: "1px solid #DBEAFE", borderRadius: 6, fontSize: 11, color: "#1D4ED8" }}>
                    <span style={{ flex: 1 }}>改动只写入{bp === "tablet" ? "平板" : "手机"}，桌面不受影响</span>
                    <button onClick={clearOverride} disabled={!hasOverride(selected, bp)} style={{ ...btn(!hasOverride(selected, bp)), height: 22, padding: "0 7px", fontSize: 10.5 }}>
                      清除
                    </button>
                  </div>
                ) : null}

                {selected.type === "instance" ? (
                  <div style={{ padding: "9px 10px", marginBottom: 10, background: "#F5F3FF", border: "1px solid #DDD6FE", borderRadius: 8, fontSize: 11.5, color: "#5B21B6", lineHeight: 1.7 }}>
                    实例来自母版「{findMaster(doc, selected.props.masterId)?.name ?? "已删除"}」，内容跟着母版走。
                    <br />
                    要单独改这一份，点下面「解除母版」。
                  </div>
                ) : null}

                {selectedDef.fields?.length ? (
                  <>
                    <SectionTitle text="内容" />
                    {selectedDef.fields.map((f) => {
                      const value = selected.props?.[f.key];
                      if (f.kind === "bool") {
                        return (
                          <Row key={f.key} label={f.label}>
                            <input type="checkbox" checked={!!value} onChange={(e) => patchNode(selected.id, { props: { [f.key]: e.target.checked } })} />
                          </Row>
                        );
                      }
                      if (f.kind === "textarea") {
                        return (
                          <div key={f.key} style={{ marginBottom: 8 }}>
                            <div style={{ fontSize: 11.5, color: "#6B7280", margin: "6px 0 4px" }}>{f.label}</div>
                            <textarea
                              value={String(value ?? "")}
                              onChange={(e) => patchNode(selected.id, { props: { [f.key]: e.target.value } })}
                              rows={4}
                              style={{ width: "100%", fontSize: 12, padding: 8, border: "1px solid #E5E7EB", borderRadius: 6, resize: "vertical", boxSizing: "border-box", fontFamily: "inherit" }}
                            />
                          </div>
                        );
                      }
                      if (f.kind === "image") {
                        return (
                          <div key={f.key} style={{ marginBottom: 8 }}>
                            <div style={{ fontSize: 11.5, color: "#6B7280", margin: "6px 0 4px" }}>{f.label}</div>
                            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                              <input
                                value={String(value ?? "")}
                                placeholder="粘贴图片地址，或点上传"
                                onChange={(e) => patchNode(selected.id, { props: { [f.key]: e.target.value } })}
                                style={{ ...inputCss, flex: 1, minWidth: 0 }}
                              />
                              <label style={{ ...btn(false), height: 28, display: "inline-flex", alignItems: "center", padding: "0 8px", fontSize: 11.5, cursor: "pointer" }}>
                                上传
                                <input
                                  type="file"
                                  accept="image/*"
                                  style={{ display: "none" }}
                                  onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = "";
                                    if (!file) return;
                                    try {
                                      const url = await readImageFile(file);
                                      patchNode(selected.id, { props: { [f.key]: url } });
                                      setToast(`已载入图片（${Math.round(url.length / 1024)} KB）`);
                                    } catch {
                                      setToast("图片读取失败");
                                    }
                                  }}
                                />
                              </label>
                            </div>
                            {value ? (
                              <img src={String(value)} alt="" style={{ width: "100%", height: 62, objectFit: "cover", borderRadius: 6, marginTop: 6, border: "1px solid #E5E7EB" }} />
                            ) : null}
                            <div style={{ fontSize: 11.5, color: "#6B7280", margin: "8px 0 4px" }}>内置图</div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                              {ASSETS.map((a) => (
                                <button
                                  key={a.id}
                                  title={a.label}
                                  onClick={() => {
                                    patchNode(selected.id, { props: { [f.key]: a.src } });
                                    setToast(`已套用内置图「${a.label}」`);
                                  }}
                                  style={{
                                    height: 34,
                                    padding: 0,
                                    borderRadius: 5,
                                    border: `1.5px solid ${value === a.src ? "#2563EB" : "#E5E7EB"}`,
                                    backgroundImage: `url(${a.src})`,
                                    backgroundSize: "cover",
                                    backgroundPosition: "center",
                                    cursor: "pointer",
                                  }}
                                />
                              ))}
                            </div>
                            {value ? (
                              <button onClick={() => patchNode(selected.id, { props: { [f.key]: "" } })} style={{ ...btn(false), width: "100%", marginTop: 4, fontSize: 11 }}>
                                清除图片
                              </button>
                            ) : null}
                          </div>
                        );
                      }
                      if (f.kind === "select") {
                        return (
                          <Row key={f.key} label={f.label}>
                            <Select value={String(value ?? "")} onChange={(v) => patchNode(selected.id, { props: { [f.key]: v } })} options={f.options ?? []} width={150} />
                          </Row>
                        );
                      }
                      if (f.kind === "number") {
                        return (
                          <Row key={f.key} label={f.label}>
                            <NumBox value={value == null ? undefined : Number(value)} min={f.min} max={f.max} onChange={(v) => patchNode(selected.id, { props: { [f.key]: v } })} width={150} />
                          </Row>
                        );
                      }
                      return (
                        <Row key={f.key} label={f.label}>
                          <input
                            value={String(value ?? "")}
                            onChange={(e) => patchNode(selected.id, { props: { [f.key]: e.target.value } })}
                            style={{ ...inputCss, width: 150 }}
                          />
                        </Row>
                      );
                    })}
                  </>
                ) : null}

                <SectionTitle text="样式" />
                <Row label="内边距">
                  <NumBox value={selected.style?.padding} onChange={(v) => patchNode(selected.id, { style: { padding: v } })} width={64} />
                  <span style={{ fontSize: 10.5, color: "#9CA3AF" }}>px</span>
                </Row>
                <Row label="间距 gap">
                  <NumBox value={selected.style?.gap} onChange={(v) => patchNode(selected.id, { style: { gap: v } })} width={64} />
                  <span style={{ fontSize: 10.5, color: "#9CA3AF" }}>px</span>
                </Row>
                <Row label="圆角">
                  <NumBox value={selected.style?.radius} onChange={(v) => patchNode(selected.id, { style: { radius: v } })} width={64} />
                  <span style={{ fontSize: 10.5, color: "#9CA3AF" }}>px</span>
                </Row>

                <SectionTitle text="快设" hint="点一下套用" />
                <Row label="内边距">
                  <Chips
                    label="内边距"
                    value={selected.style?.padding}
                    options={[0, 8, 16, 24]}
                    onPick={(v) => patchNode(selected.id, { style: { padding: v, pt: undefined, pr: undefined, pb: undefined, pl: undefined } })}
                  />
                </Row>
                <Row label="间距">
                  <Chips label="间距" value={selected.style?.gap} options={[0, 8, 12, 16]} onPick={(v) => patchNode(selected.id, { style: { gap: v } })} />
                </Row>
                <Row label="圆角">
                  <Chips label="圆角" value={selected.style?.radius} options={[0, 8, 12, 16]} onPick={(v) => patchNode(selected.id, { style: { radius: v } })} />
                </Row>
                <Row label="字号">
                  <Chips label="字号" value={selected.style?.fontSize} options={[12, 14, 17, 20]} onPick={(v) => patchNode(selected.id, { style: { fontSize: v } })} />
                </Row>
                <Row label="底色">
                  <Select value={selected.style?.bg ?? ""} onChange={(v) => patchNode(selected.id, { style: { bg: v } })} options={[{ value: "", label: "无" }, ...COLOR_OPTIONS]} width={150} />
                </Row>
                <Row label="文字色">
                  <Select value={selected.style?.color ?? ""} onChange={(v) => patchNode(selected.id, { style: { color: v } })} options={[{ value: "", label: "默认" }, ...COLOR_OPTIONS]} width={150} />
                </Row>
                <Row label="描边">
                  <NumBox value={selected.style?.borderWidth} onChange={(v) => patchNode(selected.id, { style: { borderWidth: v } })} width={64} />
                  <Select value={selected.style?.borderColor ?? "border"} onChange={(v) => patchNode(selected.id, { style: { borderColor: v } })} options={COLOR_OPTIONS} width={78} />
                </Row>
                <Row label="阴影">
                  <Select
                    value={selected.style?.shadow ?? "none"}
                    onChange={(v) => patchNode(selected.id, { style: { shadow: v as any } })}
                    options={[
                      { value: "none", label: "无" },
                      { value: "sm", label: "小" },
                      { value: "md", label: "中" },
                      { value: "lg", label: "大" },
                    ]}
                    width={150}
                  />
                </Row>
                <Row label="字号">
                  <NumBox value={selected.style?.fontSize} onChange={(v) => patchNode(selected.id, { style: { fontSize: v } })} width={64} />
                  <Select
                    value={String(selected.style?.fontWeight ?? 400)}
                    onChange={(v) => patchNode(selected.id, { style: { fontWeight: Number(v) } })}
                    options={[
                      { value: "400", label: "常规" },
                      { value: "500", label: "中黑" },
                      { value: "600", label: "半粗" },
                      { value: "700", label: "粗体" },
                    ]}
                    width={78}
                  />
                </Row>
                <Row label="宽度">
                  <Select
                    value={selected.style?.widthMode ?? "hug"}
                    onChange={(v) => patchNode(selected.id, { style: { widthMode: v as any } })}
                    options={[
                      { value: "hug", label: "自适应" },
                      { value: "fill", label: "撑满" },
                      { value: "fixed", label: "固定" },
                    ]}
                    width={78}
                  />
                  <NumBox value={selected.style?.width} onChange={(v) => patchNode(selected.id, { style: { width: v, widthMode: "fixed" } })} width={64} />
                </Row>
                <Row label="高度">
                  <Select
                    value={selected.style?.heightMode ?? "hug"}
                    onChange={(v) => patchNode(selected.id, { style: { heightMode: v as any } })}
                    options={[
                      { value: "hug", label: "自适应" },
                      { value: "fill", label: "撑满" },
                      { value: "fixed", label: "固定" },
                    ]}
                    width={78}
                  />
                  <NumBox value={selected.style?.height} onChange={(v) => patchNode(selected.id, { style: { height: v, heightMode: "fixed" } })} width={64} />
                </Row>

                {isContainer(selected.type) ? (
                  <>
                    <SectionTitle text="布局" />
                    <Row label="模式">
                      <Select
                        value={selected.layout?.mode ?? "stack"}
                        onChange={(v) => {
                          if (v === "absolute") {
                            patchNode(selected.id, {
                              layout: { mode: "absolute", x: selected.layout?.x ?? 40, y: selected.layout?.y ?? 40 },
                            });
                          } else {
                            patchNode(selected.id, { layout: { mode: v as any } });
                          }
                        }}
                        options={[
                          { value: "stack", label: "堆叠" },
                          { value: "grid", label: "栅格" },
                          { value: "absolute", label: "自由定位" },
                        ]}
                        width={150}
                      />
                    </Row>
                    {selected.layout?.mode === "absolute" ? (
                      <>
                        <Row label="X / Y">
                          <div style={{ display: "flex", gap: 6 }}>
                            <NumBox value={selected.layout?.x} onChange={(v) => patchNode(selected.id, { layout: { x: v ?? 0 } })} width={70} />
                            <NumBox value={selected.layout?.y} onChange={(v) => patchNode(selected.id, { layout: { y: v ?? 0 } })} width={70} />
                          </div>
                        </Row>
                        <Row label="宽 / 高">
                          <div style={{ display: "flex", gap: 6 }}>
                            <NumBox value={selected.layout?.w} onChange={(v) => patchNode(selected.id, { layout: { w: v } })} width={70} />
                            <NumBox value={selected.layout?.h} onChange={(v) => patchNode(selected.id, { layout: { h: v } })} width={70} />
                          </div>
                        </Row>
                        <button onClick={() => resetLayout()} style={{ ...btn(false), width: "100%", marginTop: 2, marginBottom: 4 }} title="清掉 X/Y/宽高，回到父容器的自动排布">
                          还原为自动排布
                        </button>
                        <div style={{ fontSize: 10.5, color: "#9CA3AF", lineHeight: 1.6, marginBottom: 6 }}>
                          直接在画布上拖动元素，就会切成自由摆放；拖右下角可以改宽高。
                        </div>
                      </>
                    ) : null}
                    {(selected.layout?.mode ?? "stack") === "stack" ? (
                      <>
                        <Row label="方向">
                          <Select
                            value={selected.layout?.direction ?? "column"}
                            onChange={(v) => patchNode(selected.id, { layout: { direction: v as any } })}
                            options={[
                              { value: "column", label: "纵向" },
                              { value: "row", label: "横向" },
                            ]}
                            width={150}
                          />
                        </Row>
                        <Row label="主轴对齐">
                          <Select
                            value={selected.layout?.justify ?? "start"}
                            onChange={(v) => patchNode(selected.id, { layout: { justify: v as any } })}
                            options={[
                              { value: "start", label: "起点" },
                              { value: "center", label: "居中" },
                              { value: "end", label: "终点" },
                              { value: "between", label: "两端" },
                            ]}
                            width={150}
                          />
                        </Row>
                        <Row label="交叉轴">
                          <Select
                            value={selected.layout?.align ?? "stretch"}
                            onChange={(v) => patchNode(selected.id, { layout: { align: v as any } })}
                            options={[
                              { value: "stretch", label: "拉伸" },
                              { value: "start", label: "起点" },
                              { value: "center", label: "居中" },
                              { value: "end", label: "终点" },
                            ]}
                            width={150}
                          />
                        </Row>
                      </>
                    ) : null}
                    {selected.layout?.mode === "grid" ? (
                      <Row label="列数">
                        <NumBox value={selected.layout?.columns} min={1} max={24} onChange={(v) => patchNode(selected.id, { layout: { columns: v } })} width={150} />
                      </Row>
                    ) : null}
                    {selected.layout?.mode !== "absolute" ? (
                      <Row label="横向跨列">
                        <NumBox value={selected.layout?.colSpan} min={1} max={12} onChange={(v) => patchNode(selected.id, { layout: { colSpan: v } })} width={150} />
                      </Row>
                    ) : null}
                  </>
                ) : null}

                <SectionTitle text="操作" />
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 4 }}>
                  <button onClick={() => doDuplicate()} style={btn(false)}>
                    复制
                  </button>
                  <button onClick={() => doRemove()} style={btn(false)}>
                    删除
                  </button>
                  <button onClick={() => doMove(-1)} style={btn(false)}>
                    上移
                  </button>
                  <button onClick={() => doMove(1)} style={btn(false)}>
                    下移
                  </button>
                </div>
                <button onClick={doWrap} style={{ ...btn(false), width: "100%", marginTop: 6 }} title="把选中元素包进一个横向容器">
                  包一层（组合）
                </button>
                {isContainer(selected.type) ? (
                  <button onClick={doSaveMaster} style={{ ...btn(false), width: "100%", marginTop: 6 }} title="存成母版，之后可从左侧母版库放实例">
                    存为母版
                  </button>
                ) : null}
                {selected.type === "instance" ? (
                  <button onClick={doDetach} style={{ ...btn(false), width: "100%", marginTop: 6 }} title="复制一份内容变成普通节点，之后不再联动">
                    解除母版（变可编辑）
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <SectionTitle text="页面设置" />
                <Row label="页面名称">
                  <input
                    value={page.name}
                    onChange={(e) => {
                      const pages = doc.pages.map((p, i) => (i === pageIndex ? { ...p, name: e.target.value } : p));
                      commit({ ...doc, pages });
                    }}
                    style={{ ...inputCss, width: 150 }}
                  />
                </Row>
                <Row label="画布宽">
                  <NumBox value={page.width} min={320} max={2560} onChange={(v) => commit({ ...doc, pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, width: v ?? 1280 } : p)) })} width={150} />
                </Row>
                <Row label="画布高">
                  <NumBox value={page.height} min={320} max={2560} onChange={(v) => commit({ ...doc, pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, height: v ?? 800 } : p)) })} width={150} />
                </Row>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 10 }}>
                  <button onClick={() => addPage("blank")} style={btn(false)}>
                    新建空白页
                  </button>
                  <button onClick={() => addPage("dup")} style={btn(false)}>
                    复制当前页
                  </button>
                </div>
                <button onClick={delPage} disabled={doc.pages.length <= 1} style={{ ...btn(doc.pages.length <= 1), width: "100%", marginTop: 6 }}>
                  删除当前页
                </button>
                <div style={{ marginTop: 14, padding: 12, background: "#F9FAFB", borderRadius: 8, fontSize: 11.5, color: "#6B7280", lineHeight: 1.7 }}>
                  点中画布里的任意元素即可改它的样式；直接拖动元素会切成自由摆放，拖右下角改宽高，Delete 或浮动条上的「删除」移除。按住 Shift 点选可多选，拖动会成组移动。把左侧组件拖到卡片或画框里会自动落进容器；双击空白处取消选中。
                </div>
                <SectionTitle text="本页统计" />
                <div style={{ fontSize: 11.5, color: "#6B7280", lineHeight: 1.8 }}>
                  节点 {nodeCount} 个 · 主题 {theme.name}
                  <br />
                  页面 {doc.pages.length} 个 · 已保存到本地
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      {templateOpen ? (
        <div
          onClick={() => setTemplateOpen(false)}
          style={{ position: "fixed", left: 0, top: 0, right: 0, bottom: 0, background: "rgba(17,24,39,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: 720, maxHeight: "82vh", overflow: "auto", background: "#fff", borderRadius: 14, padding: 20, boxShadow: "0 24px 60px rgba(0,0,0,.25)" }}
          >
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#111827" }}>模板库</div>
              <div style={{ fontSize: 11.5, color: "#9CA3AF" }}>10 套整页 · 套完再改比从零搭快得多</div>
            </div>
            <div style={{ fontSize: 11.5, color: "#6B7280", marginBottom: 14 }}>「套到当前页」会覆盖现有内容（可撤销）；「新开一页」插在当前页后面。</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {PAGE_TEMPLATES.map((t) => (
                <div key={t.key} style={{ border: "1px solid #EEF0F4", borderRadius: 10, padding: "12px 12px 10px", background: "#FAFBFC" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{t.label}</span>
                    <span style={{ fontSize: 10.5, color: "#9CA3AF" }}>{t.width}×{t.height}</span>
                  </div>
                  <div style={{ fontSize: 11, color: "#9CA3AF", margin: "3px 0 9px" }}>{t.hint}</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button onClick={() => applyTemplate(t, "replace")} style={{ ...btn(false), flex: 1, height: 26, fontSize: 11 }}>
                      套到当前页
                    </button>
                    <button onClick={() => applyTemplate(t, "new")} style={{ ...btn(false), flex: 1, height: 26, fontSize: 11 }}>
                      新开一页
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {report ? (
        <div
          onClick={() => setReport(null)}
          style={{ position: "fixed", left: 0, top: 0, right: 0, bottom: 0, background: "rgba(17,24,39,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: 400, background: "#fff", borderRadius: 14, padding: 20, boxShadow: "0 24px 60px rgba(0,0,0,.25)" }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#111827", marginBottom: 10 }}>导入完成</div>
            <div style={{ fontSize: 12.5, color: "#4B5563", lineHeight: 2 }}>
              标题：{report.title}
              <br />
              原版本 {report.version} · 页面 {report.pages} 个 · 节点 {report.nodes} 个
            </div>
            {report.notes.length ? (
              <div style={{ marginTop: 10, padding: 10, background: "#F9FAFB", borderRadius: 8, fontSize: 11.5, color: "#6B7280", lineHeight: 1.9 }}>
                {report.notes.map((n, i) => (
                  <div key={i}>· {n}</div>
                ))}
              </div>
            ) : null}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
              <button onClick={() => setReport(null)} style={btn(false)}>
                看一下
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: "#111827", color: "#fff", padding: "8px 14px", borderRadius: 8, fontSize: 12.5, boxShadow: "0 8px 24px rgba(0,0,0,.2)" }}>
          {toast}
        </div>
      ) : null}
    </div>
  );
}

function btn(disabled: boolean): CSSProperties {
  return {
    height: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid #E5E7EB",
    background: "#fff",
    color: disabled ? "#C0C4CC" : "#374151",
    fontSize: 12,
    cursor: disabled ? "not-allowed" : "pointer",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
  };
}

function SectionTitle({ text, hint }: { text: string; hint?: string }) {  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 14, marginBottom: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>{text}</span>
      {hint ? <span style={{ fontSize: 10.5, color: "#9CA3AF" }}>{hint}</span> : null}
    </div>
  );
}

function Outline({
  node,
  depth,
  selectedId,
  onSelect,
  onDragNode,
}: {
  node: ProtoNode;
  depth: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDragNode: (id: string) => void;
}) {
  const def = REGISTRY[node.type];
  const active = selectedId === node.id;
  return (
    <div>
      <div
        draggable
        data-outline-id={node.id}
        onDragStart={(e) => {
          onDragNode(node.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", node.id);
        }}
        onDragEnd={() => onDragNode("")}
        onClick={() => onSelect(node.id)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "5px 8px",
          paddingLeft: 8 + depth * 12,
          fontSize: 11.5,
          cursor: "move",
          background: active ? "#EEF2FF" : "transparent",
          color: active ? "#3730A3" : "#4B5563",
          borderBottom: "1px solid #F3F4F6",
          userSelect: "none",
        }}
      >
        <Ico name={def?.icon ?? "square"} size={12} color={active ? "#4F46E5" : "#9CA3AF"} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {node.name || node.props?.text || node.props?.label || def?.label || node.type}
        </span>
        {node.bp && Object.keys(node.bp).length > 0 ? <span style={{ marginLeft: "auto", fontSize: 9.5, color: "#165DFF" }}>BP</span> : null}
      </div>
      {(node.children ?? []).map((c) => (
        <Outline key={c.id} node={c} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} onDragNode={onDragNode} />
      ))}
    </div>
  );
}

type PadSide = "pt" | "pr" | "pb" | "pl";

/** 选中框：四边 padding 手柄 + 尺寸标签 + 内边距虚线 */
function SelectionOverlay({
  rect,
  node,
  onPadStart,
  onResizeStart,
  onDuplicate,
  onRemove,
  canRemove,
}: {
  rect: Box;
  node: ProtoNode;
  guides: { v: number[]; h: number[] } | null;
  onPadStart: (side: PadSide, e: ReactPointerEvent) => void;
  onResizeStart: (e: ReactPointerEvent) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  canRemove: boolean;
}) {
  const st = node.style ?? {};
  const defPad = REGISTRY[node.type]?.defaults?.style?.padding ?? 0;
  const pt = st.pt ?? st.paddingY ?? st.padding ?? defPad;
  const pr = st.pr ?? st.paddingX ?? st.padding ?? defPad;
  const pb = st.pb ?? st.paddingY ?? st.padding ?? defPad;
  const pl = st.pl ?? st.paddingX ?? st.padding ?? defPad;

  const knob: CSSProperties = {
    position: "absolute",
    width: 14,
    height: 14,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "auto",
  };

  const miniBtn: CSSProperties = {
    height: 22,
    padding: "0 7px",
    border: "1px solid rgba(17,24,39,.12)",
    background: "#fff",
    borderRadius: 4,
    fontSize: 10.5,
    color: "#374151",
    cursor: "pointer",
    whiteSpace: "nowrap",
    pointerEvents: "auto",
    boxShadow: "0 1px 2px rgba(17,24,39,.06)",
  };

  return (
    <div style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none", zIndex: 2 }}>
      {/* 选中即用的浮动操作条：复制 / 删除（不用记快捷键） */}
      {canRemove ? (
        <div
          style={{
            position: "absolute",
            left: rect.x + rect.w,
            top: Math.max(0, rect.y - 44),
            transform: "translateX(-100%)",
            display: "flex",
            gap: 4,
            padding: 3,
            background: "rgba(255,255,255,.96)",
            border: "1px solid rgba(17,24,39,.12)",
            borderRadius: 6,
            boxShadow: "0 4px 14px rgba(17,24,39,.12)",
            pointerEvents: "auto",
          }}
        >
          <button onClick={() => onDuplicate()} title="复制这个元素" style={miniBtn}>
            复制
          </button>
          <button onClick={() => onRemove()} title="删除这个元素（也可按 Delete）" style={{ ...miniBtn, color: "#B91C1C", borderColor: "rgba(185,28,28,.22)" }}>
            删除
          </button>
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          left: rect.x,
          top: rect.y - 20,
          height: 17,
          display: "flex",
          alignItems: "center",
          padding: "0 5px",
          fontSize: 10.5,
          color: "#4F46E5",
          background: "rgba(255,255,255,.92)",
          border: "1px solid rgba(99,102,241,.28)",
          borderRadius: 4,
          whiteSpace: "nowrap",
        }}
      >
        {Math.round(rect.w)} × {Math.round(rect.h)}
      </div>

      {pt + pr + pb + pl > 0 ? (
        <div
          style={{
            position: "absolute",
            left: rect.x + pl,
            top: rect.y + pt,
            width: Math.max(0, rect.w - pl - pr),
            height: Math.max(0, rect.h - pt - pb),
            border: "1px dashed rgba(99,102,241,.45)",
            borderRadius: 4,
          }}
        />
      ) : null}

      <div onPointerDown={(e) => onPadStart("pt", e)} title="上下拖动改上内边距" style={{ ...knob, left: rect.x + rect.w / 2 - 7, top: rect.y - 7, cursor: "ns-resize" }}>
        <span style={{ width: 8, height: 8, background: "#fff", border: "1px solid #6366F1", borderRadius: 2, boxShadow: "0 1px 2px rgba(0,0,0,.18)" }} />
      </div>
      <div onPointerDown={(e) => onPadStart("pb", e)} title="上下拖动改下内边距" style={{ ...knob, left: rect.x + rect.w / 2 - 7, top: rect.y + rect.h - 7, cursor: "ns-resize" }}>
        <span style={{ width: 8, height: 8, background: "#fff", border: "1px solid #6366F1", borderRadius: 2, boxShadow: "0 1px 2px rgba(0,0,0,.18)" }} />
      </div>
      <div onPointerDown={(e) => onPadStart("pl", e)} title="左右拖动改左内边距" style={{ ...knob, left: rect.x - 7, top: rect.y + rect.h / 2 - 7, cursor: "ew-resize" }}>
        <span style={{ width: 8, height: 8, background: "#fff", border: "1px solid #6366F1", borderRadius: 2, boxShadow: "0 1px 2px rgba(0,0,0,.18)" }} />
      </div>
      <div onPointerDown={(e) => onPadStart("pr", e)} title="左右拖动改右内边距" style={{ ...knob, left: rect.x + rect.w - 7, top: rect.y + rect.h / 2 - 7, cursor: "ew-resize" }}>
        <span style={{ width: 8, height: 8, background: "#fff", border: "1px solid #6366F1", borderRadius: 2, boxShadow: "0 1px 2px rgba(0,0,0,.18)" }} />
      </div>

      {/* 右下角改宽高：拖一下就能自定义尺寸 */}
      <div
        onPointerDown={onResizeStart}
        title="拖动改宽高（首次拖动会自动转为自由摆放）"
        style={{
          position: "absolute",
          left: rect.x + rect.w - 3,
          top: rect.y + rect.h - 3,
          width: 16,
          height: 16,
          cursor: "nwse-resize",
          pointerEvents: "auto",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "flex-end",
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            background: "#6366F1",
            borderRadius: 2,
            boxShadow: "0 1px 3px rgba(0,0,0,.28)",
          }}
        />
      </div>
    </div>
  );
}


