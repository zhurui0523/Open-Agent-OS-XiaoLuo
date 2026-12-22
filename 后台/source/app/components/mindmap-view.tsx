/**
 * 导图工具——工作区 maps/*.md 的编辑载体。
 * 用 Mind Elixir 做编辑内核：拖拽、增删节点、撤销重做、折叠、搜索、PNG/SVG 导出；
 * Markdown 仍是唯一事实源，适配层负责树与 md 的无损往返。
 */
"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Download,
  FilePlus2,
  CornerUpLeft,
  Network,
  Plus,
  Redo2,
  RotateCcw,
  Settings2,
  Trash2,
  Undo2,
} from "lucide-react";
import type MindElixirInstance from "mind-elixir";
import type { NodeObj } from "mind-elixir";
import { parseMindmap, parseMindmapDocMeta, serializeMindmap, type MindNode } from "../lib/mindmap";
import { extractMindmapDocMeta, fromMindElixir, toMindElixir, type ElixirData } from "../lib/mindmap-elixir";
import { MindNodeInspector, type NodeInspectorPatch } from "./mindmap-node-inspector";

interface FsRow {
  path: string;
  isDir: boolean;
}

async function fsList(path: string): Promise<FsRow[]> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "list", path }),
  });
  const data = (await resp.json().catch(() => ({}))) as { rows?: FsRow[]; entries?: FsRow[]; error?: string };
  if (!resp.ok) throw new Error(data.error ?? "目录读取失败 (" + resp.status + ")");
  return data.rows ?? data.entries ?? [];
}

async function fsRead(path: string): Promise<string> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "read", path, opts: { limit: 2000 } }),
  });
  const data = (await resp.json().catch(() => ({}))) as { content?: string; error?: string };
  if (!resp.ok) throw new Error(data.error ?? "文件读取失败 (" + resp.status + ")");
  return data.content ?? "";
}

async function fsWrite(path: string, content: string): Promise<void> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "write", path, content }),
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) throw new Error(data.error ?? "写回失败 (" + resp.status + ")");
}

const btn = {
  padding: "3px 9px",
  borderRadius: 999,
  border: "1px solid #d9dce3",
  background: "#fff",
  cursor: "pointer",
  fontSize: 12,
  color: "#333",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
} as const;

const primaryBtn = {
  ...btn,
  border: "1px solid #733ee4",
  background: "#733ee4",
  color: "#fff",
  padding: "7px 16px",
  borderRadius: 8,
  fontWeight: 700,
} as const;

function fileStem(path: string): string {
  const name = path.split("/").pop() ?? "导图";
  return name.replace(/\.md$/i, "") || "导图";
}

/** 新建文件名：去掉 Windows 非法字符，保留中文，限制长度 */
function safeStem(raw: string): string {
  return (raw.trim() || "新导图")
    .replace(/\.md$/i, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "新导图";
}

function findNodeById(node: NodeObj | null, id: string): NodeObj | null {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findNodeById(child, id);
    if (hit) return hit;
  }
  return null;
}

/** Mind Elixir 的 beginEdit 只建编辑浮层，不保证它拿到焦点；不聚焦会导致浮层一直盖在节点上。 */
function focusMindEditor(host: HTMLElement) {
  const box = host.querySelector<HTMLElement>("#input-box");
  if (!box) return;
  box.focus();
  const range = document.createRange();
  range.selectNodeContents(box);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

/**
 * Mind Elixir 初始化时会把传入的宿主改成 `position:relative` 且高度由内容撑开，
 * 结果是画布只占中间一小块，看起来像“画布只有一半、有边界”。
 * 初始化后强制恢复成铺满父容器的绝对定位宿主，白底才覆盖整个工作区。
 */
function fillMindHost(host: HTMLElement) {
  Object.assign(host.style, {
    position: "absolute",
    top: "0",
    right: "0",
    bottom: "0",
    left: "0",
    width: "100%",
    height: "100%",
  });
}

/**
 * 内核自带的 move() 会把画布夹在“内容包围盒中心 = 容器中心”之间，
 * 拖到内容贴边就拖不动了，这就是用户看到的“边界”。
 * 无限画布必须绕过这层夹取，直接改 map 的 translate，不限制范围。
 */
function moveMindUnbounded(mind: MindElixirInstance, dx: number, dy: number) {
  const map = mind.map;
  if (!map) {
    mind.move(dx, dy);
    return;
  }
  const current = map.style.transform || "";
  const match = current.match(/translate3d\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px/);
  const x = match ? Number(match[1]) : 0;
  const y = match ? Number(match[2]) : 0;
  map.style.transform = `translate3d(${x + dx}px, ${y + dy}px, 0px) scale(${mind.scaleVal})`;
}

function beginTopicRename(
  mind: MindElixirInstance,
  host: HTMLElement,
  topic: ReturnType<MindElixirInstance["findEle"]>,
) {
  if (!topic) return;
  // 已经在编辑同一个节点时不要再次触发，否则会把刚打开的输入框顶掉。
  if (host.querySelector("#input-box")) return;
  if (mind.currentNode !== topic) mind.selectNode(topic);
  void mind.beginEdit(topic).catch((e: unknown) => {
    console.warn("[mindmap] beginEdit failed", e);
  });
}

/**
 * 宿主级双击桥：用 document 捕获阶段监听，而不是绑在 React 的容器 div 上。
 * 导图宿主会被反复重挂 / 重渲染，直接绑在 div 上的监听容易在重建时丢掉。
 */
type NodeMenuPayload = {
  x: number;
  y: number;
  nodeId: string | null;
  topic: string;
  isRoot: boolean;
};

type MindBridge = {
  mind: MindElixirInstance | null;
  host: HTMLElement | null;
  onNodeContextMenu?: ((payload: NodeMenuPayload) => void) | null;
};

function getMindBridge(): MindBridge {
  const w = window as unknown as {
    __xlMindBridge?: MindBridge;
    __xlMindDblBound?: boolean;
  };
  if (!w.__xlMindBridge) w.__xlMindBridge = { mind: null, host: null, onNodeContextMenu: null };
  if (!w.__xlMindDblBound) {
    w.__xlMindDblBound = true;
    // 双击改名不依赖浏览器的 dblclick：某些手势下 click / dblclick 会被内核吞掉，
    // 这里用两次 pointerup 的时间与位移自己判定，真实鼠标双击一定命中。
    let lastNodeTap: { id: string; time: number } | null = null;
    type NodeDragState = {
      id: string;
      pointerId: number;
      x: number;
      y: number;
      source: HTMLElement;
      dragging: boolean;
      ghost: HTMLDivElement | null;
      target: HTMLElement | null;
      targetOutline: string;
      targetOutlineOffset: string;
      targetShadow: string;
    };
    let nodeDown: NodeDragState | null = null;
    const idFromEl = (tpc: HTMLElement) => {
      const domId = tpc.dataset.nodeid;
      return domId?.startsWith("me") ? domId.slice(2) : domId ?? "";
    };
    function clearDropTarget(down: NodeDragState) {
      if (!down.target) return;
      down.target.style.outline = down.targetOutline;
      down.target.style.outlineOffset = down.targetOutlineOffset;
      down.target.style.boxShadow = down.targetShadow;
      down.target = null;
    }
    function paintDropTarget(down: NodeDragState, tpc: HTMLElement) {
      if (down.target === tpc) return;
      clearDropTarget(down);
      down.target = tpc;
      down.targetOutline = tpc.style.outline;
      down.targetOutlineOffset = tpc.style.outlineOffset;
      down.targetShadow = tpc.style.boxShadow;
      tpc.style.outline = "2px solid #2563eb";
      tpc.style.outlineOffset = "4px";
      tpc.style.boxShadow = "0 0 0 4px rgba(37, 99, 235, 0.18)";
    }
    function clearNodeDrag(down: NodeDragState) {
      clearDropTarget(down);
      if (down.ghost) {
        down.ghost.remove();
        down.ghost = null;
      }
      down.source.style.opacity = "";
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      if (down.source.hasPointerCapture?.(down.pointerId)) {
        down.source.releasePointerCapture(down.pointerId);
      }
      down.dragging = false;
    }
    function moveNodeGhost(down: NodeDragState, x: number, y: number) {
      if (!down.ghost) return;
      down.ghost.style.transform = `translate3d(${x + 14}px, ${y + 14}px, 0)`;
    }
    function beginNodeDrag(down: NodeDragState, event: PointerEvent) {
      const mind = w.__xlMindBridge?.mind;
      const source = mind?.findEle(down.id);
      // 根节点不能拖走，只允许普通节点改挂载。
      if (!mind || !source?.nodeObj.parent) return false;
      down.dragging = true;
      const ghost = document.createElement("div");
      Object.assign(ghost.style, {
        position: "fixed",
        left: "0",
        top: "0",
        zIndex: "10001",
        pointerEvents: "none",
        maxWidth: "260px",
        padding: "8px 12px",
        borderRadius: "9px",
        border: "1px solid #2563eb",
        background: "#ffffff",
        color: "#17161c",
        boxShadow: "0 10px 30px rgba(23, 22, 28, 0.22)",
        fontSize: "13px",
        lineHeight: "1.45",
      });
      const label = document.createElement("div");
      label.textContent = (source.textContent || "节点").trim().slice(0, 40);
      label.style.fontWeight = "600";
      const hint = document.createElement("div");
      hint.textContent = "拖到节点上松手，成为它的子节点";
      hint.style.marginTop = "3px";
      hint.style.fontSize = "11px";
      hint.style.color = "#6b6979";
      ghost.append(label, hint);
      document.body.appendChild(ghost);
      down.ghost = ghost;
      down.source.style.opacity = "0.35";
      document.body.style.userSelect = "none";
      document.body.style.cursor = "grabbing";
      try {
        down.source.setPointerCapture(event.pointerId);
      } catch {
        // pointer 已失效时忽略。
      }
      moveNodeGhost(down, event.clientX, event.clientY);
      return true;
    }
    function finishNodeDrag(down: NodeDragState) {
      const mind = w.__xlMindBridge?.mind;
      const source = mind?.findEle(down.id);
      const target = down.target ? mind?.findEle(idFromEl(down.target)) : null;
      clearNodeDrag(down);
      if (!mind || !source || !target) return;
      const sourceId = source.nodeObj.id;
      if (sourceId === target.nodeObj.id) return;
      if (source.nodeObj.parent?.id === target.nodeObj.id) return;
      // 不能把节点拖进自己的后代，否则会形成环。
      let parent = target.nodeObj.parent;
      while (parent) {
        if (parent.id === sourceId) return;
        parent = parent.parent;
      }
      void mind
        .moveNodesIn([source], target)
        .then(() => {
          const moved = mind.findEle(sourceId);
          if (moved) mind.selectNode(moved);
        })
        .catch((error: unknown) => {
          console.warn("移动节点失败", error);
        });
    }
    // 编辑浮层必须随外部点击退出：Mind Elixir 在空白处 pointerdown 会 preventDefault，
    // 不补这条监听的话，浮层永远拿不到 blur，会一直盖在节点上。
    document.addEventListener(
      "pointerdown",
      (event) => {
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
          nodeDown = null;
          return;
        }
        const target = event.target as HTMLElement | null;
        const tpc = target?.closest<HTMLElement>(".me-tpc");
        if (!tpc || !host.contains(tpc)) {
          nodeDown = null;
          lastNodeTap = null;
          return;
        }
        const domId = tpc.dataset.nodeid;
        const id = domId?.startsWith("me") ? domId.slice(2) : domId;
        if (!id) {
          nodeDown = null;
          return;
        }
        nodeDown = {
          id,
          x: event.clientX,
          y: event.clientY,
          pointerId: event.pointerId,
          source: tpc,
          dragging: false,
          ghost: null,
          target: null,
          targetOutline: "",
          targetOutlineOffset: "",
          targetShadow: "",
        };
        const topic = mind.findEle(id);
        if (topic && mind.currentNode !== topic) mind.selectNode(topic);
        // 内核自带的拖拽只认 pointerdown 正好落在 .me-tpc 本体，
        // 点在文字 span 上不会启动，表现就是“节点拖不动”。
        // 桌面鼠标改走下面的自研拖拽；触屏仍交给内核。
        if (event.pointerType === "mouse" && topic && !host.querySelector("#input-box")) {
          event.stopPropagation();
        }
      },
      true,
    );
    document.addEventListener(
      "pointerup",
      (event) => {
        const down = nodeDown;
        nodeDown = null;
        if (!down || event.button !== 0 || event.pointerType !== "mouse") return;
        if (down.dragging) {
          lastNodeTap = null;
          finishNodeDrag(down);
          return;
        }
        if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) {
          lastNodeTap = null;
          return;
        }
        const now = Date.now();
        if (!lastNodeTap || lastNodeTap.id !== down.id || now - lastNodeTap.time > 420) {
          lastNodeTap = { id: down.id, time: now };
          return;
        }
        lastNodeTap = null;
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        const topic = mind.findEle(down.id);
        if (!topic) return;
        event.preventDefault();
        beginTopicRename(mind, host, topic);
      },
      true,
    );
    // 自己的空白拖拽平移：比依赖内核手势稳，鼠标在画布任意空白处都能拖。
    let panState: { x: number; y: number; pointerId: number } | null = null;
    document.addEventListener(
      "pointerdown",
      (event) => {
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        if (event.button !== 0 || event.pointerType !== "mouse") return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (!target || !host.contains(target)) return;
        if (target.closest(".me-tpc, .me-epd, .me-summary, svg, button, input, textarea, select, [contenteditable='true']")) return;
        event.preventDefault();
        event.stopPropagation();
        mind.clearSelection();
        panState = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
        host.setPointerCapture(event.pointerId);
        host.style.cursor = "grabbing";
      },
      true,
    );
    document.addEventListener(
      "pointermove",
      (event) => {
        if (!panState) return;
        const bridge = w.__xlMindBridge;
        const dx = event.clientX - panState.x;
        const dy = event.clientY - panState.y;
        panState.x = event.clientX;
        panState.y = event.clientY;
        bridge?.mind && moveMindUnbounded(bridge.mind, dx, dy);
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    document.addEventListener(
      "pointermove",
      (event) => {
        const down = nodeDown;
        if (!down || down.pointerId !== event.pointerId || event.pointerType !== "mouse") return;
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        if (host.querySelector("#input-box")) {
          clearNodeDrag(down);
          nodeDown = null;
          return;
        }
        if (!down.dragging) {
          if (Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 6) return;
          if (!beginNodeDrag(down, event)) {
            nodeDown = null;
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        moveNodeGhost(down, event.clientX, event.clientY);
        const hit = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        const candidate = hit?.closest<HTMLElement>(".me-tpc") ?? null;
        if (!candidate || !host.contains(candidate) || candidate === down.source) {
          clearDropTarget(down);
          return;
        }
        const candidateId = idFromEl(candidate);
        if (!candidateId) {
          clearDropTarget(down);
          return;
        }
        // 不能把节点拖到自己的后代上，否则会形成环。
        let parent = mind.findEle(candidateId)?.nodeObj.parent;
        while (parent) {
          if (parent.id === down.id) {
            clearDropTarget(down);
            return;
          }
          parent = parent.parent;
        }
        paintDropTarget(down, candidate);
      },
      true,
    );
    const endNodeDrag = (event: PointerEvent) => {
      const down = nodeDown;
      if (!down || down.pointerId !== event.pointerId) return;
      nodeDown = null;
      clearNodeDrag(down);
    };
    document.addEventListener("pointercancel", endNodeDrag, true);
    const endPan = (event: PointerEvent) => {
      if (!panState) return;
      const bridge = w.__xlMindBridge;
      const host = bridge?.host;
      if (host?.hasPointerCapture(panState.pointerId)) {
        host.releasePointerCapture(panState.pointerId);
      }
      if (host) host.style.cursor = "";
      panState = null;
      event.stopPropagation();
    };
    document.addEventListener("pointerup", endPan, true);
    document.addEventListener("pointercancel", endPan, true);
    document.addEventListener(
      "pointerdown",
      (event) => {
        const bridge = w.__xlMindBridge;
        const host = bridge?.host;
        if (!host) return;
        const box = host.querySelector<HTMLElement>("#input-box");
        if (!box) return;
        const target = event.target as Node | null;
        if (target && (target === box || box.contains(target))) return;
        // 浮层没拿到焦点时 blur() 是空操作，强制走一遍 focus→blur 才能触发提交并移除。
        box.focus();
        box.blur();
      },
      true,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (event.detail < 2) return;
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        const target = event.target as HTMLElement | null;
        if (!target || !host.contains(target)) return;
        const tpc = target.closest<HTMLElement>(".me-tpc");
        const domId = tpc?.dataset.nodeid;
        const id = domId?.startsWith("me") ? domId.slice(2) : domId;
        if (!id || !findNodeById(mind.getData().nodeData, id)) return;
        const topic = mind.findEle(id);
        if (!topic) return;
        event.preventDefault();
        event.stopPropagation();
        beginTopicRename(mind, host, topic);
      },
      true,
    );
    document.addEventListener(
      "dblclick",
      (event) => {
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        const target = event.target as HTMLElement | null;
        if (!target || !host.contains(target)) return;
        const tpc = target.closest<HTMLElement>(".me-tpc");
        const domId = tpc?.dataset.nodeid;
        // DOM 上是 data-nodeid="me<id>"，findNodeById / findEle 用的是不带 me 前缀的原始 id。
        const id = domId?.startsWith("me") ? domId.slice(2) : domId;
        if (!id || !findNodeById(mind.getData().nodeData, id)) return;
        const topic = mind.findEle(id);
        if (!topic) return;
        event.preventDefault();
        beginTopicRename(mind, host, topic);
      },
      true,
    );
    // 节点右键菜单：不用内核自带菜单（它会被画布手势吞掉），
    // 这里统一接管右键，交给 React 渲染中文菜单。
    document.addEventListener(
      "contextmenu",
      (event) => {
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        const target = event.target as HTMLElement | null;
        if (!target || !host.contains(target)) return;
        event.preventDefault();
        event.stopPropagation();
        const tpc = target.closest<HTMLElement>(".me-tpc");
        const editingInput = target.closest("#input-box");
        // 改名浮层是覆盖在节点上的独立层，不隶属于 .me-tpc。
        // 右键它时先把编辑提交掉，再把菜单挂到当前节点上。
        const inputBox = host.querySelector<HTMLElement>("#input-box");
        if (inputBox) inputBox.blur();
        let topic = null;
        if (tpc) {
          const id = idFromEl(tpc);
          topic = id ? mind.findEle(id) : null;
        } else if (editingInput) {
          topic = mind.currentNode;
        }
        if (!topic) {
          bridge.onNodeContextMenu?.({
            x: event.clientX,
            y: event.clientY,
            nodeId: null,
            topic: "",
            isRoot: false,
          });
          return;
        }
        if (mind.currentNode !== topic) mind.selectNode(topic);
        bridge.onNodeContextMenu?.({
          x: event.clientX,
          y: event.clientY,
          nodeId: topic.nodeObj.id,
          topic: topic.nodeObj.topic,
          isRoot: !topic.nodeObj.parent,
        });
      },
      true,
    );
    // Enter：选中节点后直接新建同级节点。
    // 编辑态（#input-box / input / textarea / contenteditable）必须放行，
    // 否则用户改名字时按回车会被这里截走。
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" || event.repeat || event.isComposing) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const bridge = w.__xlMindBridge;
        const mind = bridge?.mind;
        const host = bridge?.host;
        if (!mind || !host) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        // 点选节点后焦点通常仍在 body，不能因为 body 不在导图容器里就吞掉 Enter。
        if (!host.contains(target) && target !== document.body && target !== document.documentElement) return;
        if (target.closest?.("input, textarea, select, button, a, [contenteditable='true'], #input-box")) return;
        if (host.querySelector("#input-box")) return;
        const current = mind.currentNode;
        if (!current) return;
        event.preventDefault();
        event.stopPropagation();
        const action = current.nodeObj.parent ? mind.insertSibling("after") : mind.addChild();
        void Promise.resolve(action).catch(() => {
          // 内核在极端缩放下偶发拒绝插入；不打断用户当前选择。
        });
      },
      true,
    );
  }
  return w.__xlMindBridge;
}

export function MindmapView() {
  const [files, setFiles] = useState<string[]>([]);
  const [file, setFile] = useState("");
  const [dirty, setDirty] = useState(false);
  const [, setStatus] = useState("");
  const [loadError, setLoadError] = useState("");
  const [ready, setReady] = useState(false);
  const [selectedNode, setSelectedNode] = useState<NodeObj | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [nodeMenu, setNodeMenu] = useState<NodeMenuPayload | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const mindRef = useRef<MindElixirInstance | null>(null);
  const fileRef = useRef("");
  const dirtyRef = useRef(false);
  const importRef = useRef<Promise<typeof import("mind-elixir")> | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveBusyRef = useRef(false);
  const savePendingRef = useRef(false);
  const changeSeqRef = useRef(0);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!nodeMenu) return;
    const close = () => setNodeMenu(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && nodeMenuRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("wheel", close, true);
    };
  }, [nodeMenu]);

  const destroyMind = useCallback(() => {
    const bridge = getMindBridge();
    if (bridge.mind === mindRef.current) {
      bridge.mind = null;
      bridge.host = null;
      bridge.onNodeContextMenu = null;
    }
    mindRef.current?.destroy();
    mindRef.current = null;
    setNodeMenu(null);
    setSelectedNode(null);
    setInspectorOpen(false);
    setReady(false);
  }, []);

  const mountContent = useCallback(async (path: string, content: string) => {
    const roots = parseMindmap(content);
    const data = toMindElixir(roots, parseMindmapDocMeta(content));
    if (!data) throw new Error("这个导图文件是空的");
    const host = hostRef.current;
    if (!host) throw new Error("导图容器未就绪");
    destroyMind();
    host.innerHTML = "";
    if (!importRef.current) importRef.current = import("mind-elixir");
    const { default: MindElixir } = await importRef.current;
    const theme = {
      ...MindElixir.THEME,
      name: "xiaoluo",
      palette: ["#733ee4", "#7a3fe2", "#2563eb", "#0d9488", "#d97706", "#db2777"],
      cssVar: {
        ...MindElixir.THEME.cssVar,
        "--main-color": "#733ee4",
        "--main-bgcolor": "#ffffff",
        "--root-bgcolor": "#733ee4",
        "--root-color": "#ffffff",
        "--root-border-color": "#733ee4",
        "--root-radius": "10px",
        "--main-radius": "8px",
        "--bgcolor": "#fafbfc",
        "--topic-padding": "5px 10px",
        "--node-gap-x": "30px",
        "--node-gap-y": "4px",
        "--main-gap-x": "58px",
        "--main-gap-y": "18px",
        "--map-padding": "40px",
      },
    };
    const mind = new MindElixir({
      el: host,
      direction: MindElixir.RIGHT,
      editable: true,
      contextMenu: false,
      toolBar: false,
      keypress: true,
      allowUndo: true,
      newTopicName: "新节点",
      // 空白处左键拖动 = 平移画布；右键拖动才框选。
      // 默认是左键框选，普通用户会看到蓝框跟着鼠标跑，像“鼠标乱跳”。
      mouseSelectionButton: 2,
      overflowHidden: true,
      mobileMultiSelect: true,
      theme,
    });
    await mind.init(data as unknown as Parameters<MindElixirInstance["init"]>[0]);
    // 内核撤销“换父节点”时走的是 DOM 差量补丁，容易把旧位置的节点再补回来，
    // 表现为撤销一次就多出一个重复节点。这里改成整图重绘，数据仍由内核历史栈提供。
    mind.diffRefresh = (next) => {
      mind.refresh(next);
      return false;
    };
    fillMindHost(host);
    mindRef.current = mind;
    // 所有进入改名的入口（自带双击 / 工具条 / 我们的双击桥）都走这里：
    // 先清掉可能残留的编辑浮层，再聚焦新浮层，避免它一直挡在节点上导致点不中。
    const rawBeginEdit = mind.beginEdit.bind(mind);
    mind.beginEdit = (el) => {
      const existing = host.querySelector<HTMLElement>("#input-box");
      if (existing) {
        existing.focus();
        existing.blur();
      }
      const result = rawBeginEdit(el);
      focusMindEditor(host);
      requestAnimationFrame(() => focusMindEditor(host));
      return result;
    };
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    changeSeqRef.current += 1;
    fileRef.current = path;
    setFile(path);
    setReady(true);
    const bridge = getMindBridge();
    bridge.mind = mind;
    bridge.host = host;
    bridge.onNodeContextMenu = (payload) => {
      if (!payload.nodeId) {
        setNodeMenu(null);
        return;
      }
      setNodeMenu(payload);
    };
    const onSelectNodes = (nodes: NodeObj[]) => {
      const last = nodes[nodes.length - 1] as unknown as { nodeObj?: NodeObj } | undefined;
      setSelectedNode(last?.nodeObj ?? (last as NodeObj | undefined) ?? null);
    };
    const onSelectNewNode = (node: NodeObj) => {
      const topic = node as unknown as { nodeObj?: NodeObj };
      setSelectedNode(topic.nodeObj ?? node);
    };
    const onUnselectNodes = () => setSelectedNode(null);
    mind.bus.addListener("selectNodes", onSelectNodes);
    mind.bus.addListener("selectNewNode", onSelectNewNode);
    mind.bus.addListener("unselectNodes", onUnselectNodes);
    const onOperation = (event: unknown) => {
      const name = (event as { name?: string } | null)?.name;
      if (name === "beginEdit") return;
      changeSeqRef.current += 1;
      dirtyRef.current = true;
      setDirty(true);
      scheduleAutoSave();
    };
    mind.bus.addListener("operation", onOperation);
    requestAnimationFrame(() => {
      mind.scaleFit();
    });
  }, [destroyMind]);

  async function loadFiles(prefer?: string) {
    try {
      setLoadError("");
      const rows = await fsList("maps");
      const md = rows.filter((r) => !r.isDir && r.path.toLowerCase().endsWith(".md")).map((r) => r.path);
      setFiles(md);
      const next = prefer && md.includes(prefer) ? prefer : md[0] ?? "";
      if (next) {
        await openFile(next, true);
      } else {
        destroyMind();
        setFile("");
        setReady(false);
        setStatus("");
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void loadFiles();
    return () => destroyMind();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function openFile(path: string, force = false) {
    if (!path) return;
    if (!force && dirtyRef.current && !window.confirm("当前导图有未保存的修改，放弃并切换文件？")) return;
    try {
      setLoadError("");
      setStatus("载入中…");
      const content = await fsRead(path);
      await mountContent(path, content);
      setDirty(false);
      dirtyRef.current = false;
      setStatus("");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setLoadError(message);
      setStatus("打开失败：" + message);
      setReady(false);
    }
  }

  async function createMap() {
    const raw = window.prompt("给新导图起个名字（会作为根节点 / 一级标题）", "新导图");
    if (raw === null) return;
    const title = raw.trim() || "新导图";
    const stem = safeStem(title);
    let path = `maps/${stem}.md`;
    if (files.includes(path)) {
      let i = 2;
      while (files.includes(`maps/${stem}-${i}.md`)) i += 1;
      path = `maps/${stem}-${i}.md`;
    }
    const content = `# ${title}\n`;
    try {
      setLoadError("");
      setStatus("正在创建…");
      await fsWrite(path, content);
      setFiles((prev) => [path, ...prev.filter((f) => f !== path)]);
      await mountContent(path, content);
      setDirty(false);
      dirtyRef.current = false;
      setStatus("已创建 " + path);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setLoadError(message);
      setStatus("创建失败：" + message);
    }
  }

  function withMind(fn: (mind: MindElixirInstance) => void | Promise<void>) {
    const mind = mindRef.current;
    if (!mind) return;
    try {
      const result = fn(mind);
      void Promise.resolve(result).catch((e: unknown) => {
        setStatus("操作失败：" + (e instanceof Error ? e.message : String(e)));
      });
    } catch (e) {
      setStatus("操作失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  function ensureSelected(mind: MindElixirInstance) {
    if (!mind.currentNode) {
      const root = mind.findEle(mind.nodeData.id);
      if (root) mind.selectNode(root);
    }
  }

  function addChild() {
    withMind(async (mind) => {
      ensureSelected(mind);
      await mind.addChild();
    });
  }

  function addSibling() {
    withMind(async (mind) => {
      ensureSelected(mind);
      const current = mind.currentNode;
      if (!current || !current.nodeObj.parent) {
        await mind.addChild();
      } else {
        await mind.insertSibling("after");
      }
    });
  }

  function removeSelected() {    withMind(async (mind) => {
      if (!mind.currentNodes.length) return;
      if (mind.currentNodes.some((n) => n.nodeObj.id === mind.nodeData.id)) {
        setStatus("根节点不能删除");
        return;
      }
      await mind.removeNodes(mind.currentNodes);
    });
  }

  function removeNodeById(id: string) {
    withMind(async (mind) => {
      const topic = mind.findEle(id);
      if (!topic) return;
      if (!topic.nodeObj.parent) {
        setStatus("根节点不能删除");
        return;
      }
      // 右键只删被点中的节点：不复用 currentNodes，避免多选时连带删除别的节点。
      await mind.removeNodes([topic]);
    });
  }

  function insertParent() {
    withMind(async (mind) => {
      ensureSelected(mind);
      await mind.insertParent();
    });
  }

  function moveSelected(direction: "up" | "down") {
    withMind(async (mind) => {
      ensureSelected(mind);
      if (direction === "up") await mind.moveUpNode();
      else await mind.moveDownNode();
      setStatus(direction === "up" ? "已上移" : "已下移");
    });
  }

  function toggleCollapse() {
    withMind((mind) => {
      ensureSelected(mind);
      const node = mind.currentNode;
      if (!node) return;
      const collapsed = node.nodeObj.expanded === false;
      mind.expandNode(node, collapsed);
      setStatus(collapsed ? "已展开" : "已折叠");
    });
  }

  function focusSelected() {
    withMind((mind) => {
      ensureSelected(mind);
      const node = mind.currentNode;
      if (node) mind.focusNode(node);
    });
  }

  function exitFocus() {
    withMind((mind) => mind.cancelFocus());
  }

  function applyNodePatch(patch: NodeInspectorPatch) {
    const node = selectedNode;
    const mind = mindRef.current;
    if (!node || !mind) return;
    void mind.reshapeNode(mind.findEle(node.id), patch as Partial<NodeObj>).then(() => {
      const fresh = findNodeById(mind.getData().nodeData, node.id);
      if (fresh) setSelectedNode(fresh);
      setStatus("节点设置已更新");
    }).catch((e: unknown) => {
      setStatus("更新失败：" + (e instanceof Error ? e.message : String(e)));
    });
  }

  function toggleInspector() {
    if (!inspectorOpen) {
      withMind((mind) => {
        ensureSelected(mind);
        setSelectedNode(mind.currentNode?.nodeObj ?? null);
      });
    }
    setInspectorOpen((open) => !open);
  }

  function scheduleAutoSave(delay = 900) {
    if (!fileRef.current) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      // 正在改名时不抢焦点，等输入结束后再保存。
      const box = hostRef.current?.querySelector<HTMLElement>("#input-box");
      if (box && (box === document.activeElement || box.contains(document.activeElement))) {
        scheduleAutoSave(1200);
        return;
      }
      if (dirtyRef.current) void save(true);
    }, delay);
  }

  async function save(auto = false) {
    const mind = mindRef.current;
    const path = fileRef.current;
    if (!mind || !path) return;
    if (saveBusyRef.current) {
      savePendingRef.current = true;
      return;
    }
    saveBusyRef.current = true;
    let seq = changeSeqRef.current;
    let written = false;
    try {
      (mind as unknown as { flushEditingText?: () => void }).flushEditingText?.();
      seq = changeSeqRef.current;
      const data = mind.getData() as unknown as ElixirData;
      const roots = fromMindElixir(data.nodeData);
      await fsWrite(path, serializeMindmap(roots, extractMindmapDocMeta(data)));
      written = true;
      if (seq === changeSeqRef.current) {
        setDirty(false);
        dirtyRef.current = false;
      }
      setStatus(auto ? "已自动保存 " + path : "已写回 " + path);
    } catch (e) {
      console.warn("保存导图失败", e);
      setStatus("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      saveBusyRef.current = false;
      if (written && (savePendingRef.current || seq !== changeSeqRef.current)) {
        savePendingRef.current = false;
        scheduleAutoSave(500);
      }
    }
  }

  async function exportImage(format: "png") {
    const mind = mindRef.current;
    if (!mind) return;
    setStatus("正在导出 PNG…");
    try {
      const { exportImage: render, downloadUrl } = await import("@mind-elixir/export-mindmap");
      const url = await render(mind, format, { watermarkEnabled: false });
      await downloadUrl(url, fileStem(fileRef.current) + ".png");
      setStatus("已导出 PNG");
    } catch (e) {
      setStatus("导出失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function exportSvg() {
    const mind = mindRef.current;
    if (!mind) return;
    setStatus("正在导出 SVG…");
    try {
      const { downloadSvg } = await import("@erseco/mind-elixir-export-svg");
      await downloadSvg(mind, fileStem(fileRef.current) + ".svg");
      setStatus("已导出 SVG");
    } catch (e) {
      setStatus("导出失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 10px", borderBottom: "1px solid #eef0f4", flexShrink: 0, flexWrap: "wrap" }}>
        <button type="button" style={primaryBtn} title="新建一个 maps/*.md 导图" onClick={() => void createMap()}>
          <FilePlus2 size={13} /> 新建导图
        </button>
        <select
          value={file}
          onChange={(e) => void openFile(e.target.value)}
          disabled={!files.length}
          style={{ ...btn, maxWidth: 190 }}
        >
          {files.length === 0 ? <option value="">maps/ 还没有文件</option> : null}
          {files.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </select>
        <button type="button" style={btn} title="重新读取当前文件" onClick={() => void loadFiles(file)}>
          <RotateCcw size={12} />
        </button>
        <span style={{ width: 1, height: 18, background: "#eef0f4" }} />
        <button type="button" style={btn} title="给当前节点新增子节点" onClick={addChild}>
          <Plus size={12} /> 子节点
        </button>
        <button type="button" style={btn} title="在当前节点后新增同级节点" onClick={addSibling}>
          <Plus size={12} /> 同级
        </button>
        <button type="button" style={btn} title="选中节点外包一层父节点" onClick={insertParent}>
          <CornerUpLeft size={12} /> 父级
        </button>
        <button
          type="button"
          style={{ ...btn, ...(inspectorOpen ? { borderColor: "#733ee4", color: "#733ee4", background: "#f0ecfc" } : {}) }}
          title="节点标签、备注、链接、图片与样式"
          onClick={toggleInspector}
        >
          <Settings2 size={12} /> 节点
        </button>
        <button type="button" style={btn} title="删除当前选中节点（根节点不可删）" onClick={removeSelected}>
          <Trash2 size={12} />
        </button>
        <button type="button" style={btn} title="撤销（Ctrl+Z）" onClick={() => withMind((m) => m.undo())}>
          <Undo2 size={12} />
        </button>
        <button type="button" style={btn} title="重做（Ctrl+Y）" onClick={() => withMind((m) => m.redo())}>
          <Redo2 size={12} />
        </button>
        <button
          type="button"
          style={btn}
          title="展开所有折叠分支"
          onClick={() => withMind((m) => {
            const root = m.findEle(m.nodeData.id);
            if (root) m.expandNodeAll(root, true);
          })}
        >
          展开全部
        </button>
        <button type="button" style={{ ...btn, opacity: dirty ? 1 : 0.45 }} disabled={!dirty} onClick={() => void save()}>
          保存
        </button>
        <span style={{ width: 1, height: 18, background: "#eef0f4" }} />
        <button type="button" style={btn} onClick={() => void exportImage("png")} title="导出 PNG（无第三方水印）">
          <Download size={12} /> PNG
        </button>
        <button type="button" style={btn} onClick={() => void exportSvg()} title="导出矢量 SVG">
          <Download size={12} /> SVG
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative", background: "#fafbfc" }}>
        <div ref={hostRef} className="mind-elixir-host" style={{ position: "absolute", inset: 0, opacity: ready ? 1 : 0 }} />
        {!ready ? (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center", color: "#8a8f98", fontSize: 13, background: "#fafbfc", padding: 20 }}>
            <div style={{ maxWidth: 420 }}>
              <Network size={30} color="#733ee4" />
              <div style={{ fontWeight: 700, color: "#333", marginTop: 8 }}>导图工具</div>
              <div style={{ marginTop: 6, lineHeight: 1.7 }}>
                {files.length
                  ? "正在载入导图内核…"
                  : "还没有导图文件。新建后会自动写入 maps/*.md，并生成一个可编辑的根节点。"}
              </div>
              {files.length === 0 ? (
                <button type="button" style={{ ...primaryBtn, marginTop: 14 }} onClick={() => void createMap()}>
                  <FilePlus2 size={14} /> 新建第一个导图
                </button>
              ) : null}
              {loadError ? (
                <div style={{ marginTop: 14, color: "#dc2626", lineHeight: 1.6 }}>
                  {loadError}
                  <div style={{ marginTop: 8 }}>
                    <button type="button" style={btn} onClick={() => void loadFiles(file)}>
                      <RotateCcw size={12} /> 重试读取
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {ready && inspectorOpen && selectedNode ? (
          <MindNodeInspector
            node={selectedNode}
            onApply={applyNodePatch}
            onClose={() => setInspectorOpen(false)}
            onMove={moveSelected}
            onInsertParent={insertParent}
            onToggleCollapse={toggleCollapse}
            onFocus={focusSelected}
            onExitFocus={exitFocus}
          />
        ) : null}
      </div>
      <div style={{ padding: "4px 12px", borderTop: "1px solid #eef0f4", fontSize: 11, color: "#a2a0ae", flexShrink: 0 }}>
        左键拖空白平移 · 拖节点到另一节点上成为它的子节点 · 双击改字 · 右键增删 · 自动保存到 {file || "maps/*.md"}
      </div>
      {nodeMenu
        ? createPortal(
            <div
              ref={nodeMenuRef}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              style={{
                position: "fixed",
                left: Math.max(8, Math.min(nodeMenu.x, window.innerWidth - 184)),
                top: Math.max(8, Math.min(nodeMenu.y, window.innerHeight - 196)),
                width: 176,
                zIndex: 1002,
                background: "#fff",
                border: "1px solid #e9e9f0",
                borderRadius: 10,
                boxShadow: "0 12px 28px rgba(15,23,42,.16), 0 2px 8px rgba(15,23,42,.08)",
                padding: 4,
              }}
            >
              <div
                title={nodeMenu.topic}
                style={{
                  padding: "6px 8px 7px",
                  fontSize: 11,
                  color: "#a2a0ae",
                  borderBottom: "1px solid #f1f2f6",
                  marginBottom: 4,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {nodeMenu.topic || "节点"}
              </div>
              <NodeMenuItem
                icon={<Plus size={13} />}
                label="添加子节点"
                onClick={() => {
                  setNodeMenu(null);
                  addChild();
                }}
              />
              <NodeMenuItem
                icon={<Plus size={13} />}
                label="添加同级节点"
                disabled={nodeMenu.isRoot}
                onClick={() => {
                  setNodeMenu(null);
                  addSibling();
                }}
              />
              <NodeMenuItem
                icon={<CornerUpLeft size={13} />}
                label="插入父节点"
                disabled={nodeMenu.isRoot}
                onClick={() => {
                  setNodeMenu(null);
                  insertParent();
                }}
              />
              <div style={{ height: 1, background: "#f1f2f6", margin: "4px 6px" }} />
              <NodeMenuItem
                icon={<Trash2 size={13} />}
                label="删除节点"
                danger
                disabled={nodeMenu.isRoot}
                onClick={() => {
                  const id = nodeMenu.nodeId;
                  setNodeMenu(null);
                  if (id) removeNodeById(id);
                }}
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function NodeMenuItem({
  icon,
  label,
  onClick,
  disabled = false,
  danger = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? "根节点不能执行这个操作" : label}
      onClick={onClick}
      onMouseEnter={(event) => {
        if (!disabled) event.currentTarget.style.background = danger ? "#fef2f2" : "#f5f7fb";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = "transparent";
      }}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        padding: "7px 8px",
        border: "none",
        borderRadius: 6,
        background: "transparent",
        color: danger ? "#dc2626" : "#17161c",
        fontSize: 13,
        textAlign: "left",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.38 : 1,
      }}
    >
      <span style={{ display: "inline-flex", width: 14, justifyContent: "center" }}>{icon}</span>
      {label}
    </button>
  );
}
