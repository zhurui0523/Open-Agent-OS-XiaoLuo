/**
 * 导图产物模型：层级 markdown（maps/*.md）↔ 节点树 ↔ 布局坐标。
 * Markdown 是唯一事实源；面板用 Mind Elixir 编辑，布局函数保留给测试和
 * 旧渲染路径。产物永远是工作区里的普通 md 文件，换工具不搬家。
 * 思路参考 markmap（md 大纲→树）。
 */

export interface MindNodeStyle {
  fontSize?: string;
  color?: string;
  background?: string;
  fontWeight?: string;
  width?: string;
  border?: string;
  textDecoration?: string;
}

export interface MindNodeMeta {
  tags?: string[];
  icons?: string[];
  note?: string;
  hyperLink?: string;
  image?: { url: string; width: number; height: number; fit?: "fill" | "contain" | "cover" };
  style?: MindNodeStyle;
}

export interface MindNode {
  text: string;
  kind: "heading" | "item";
  /** heading 的 # 级数（1~6）；item 序列化时按树上嵌套深度算缩进，此字段仅记录解析时的排序级别 */
  level: number;
  children: MindNode[];
  /** 节点增强属性；以行尾 HTML 注释保存，不影响普通 Markdown 阅读。 */
  meta?: MindNodeMeta;
}

export interface PlacedNode {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  /** 全部子节点数（折叠时角标显示它） */
  childCount: number;
  /** 有子但当前被折叠 */
  collapsed: boolean;
  rootIndex: number;
}

export interface PlacedEdge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface MindmapLayout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

export const MINDMAP_NODE_H = 30;
const VGAP = 12;
const HGAP = 48;
const RGAP = 36;

export function mindmapNodeWidth(text: string): number {
  const chars = [...text].length;
  return Math.min(260, Math.max(76, 24 + chars * 13));
}

/**
 * 节点增强属性放在行尾注释里：
 * `- 节点 <!--xl:%7B%22tags...%22%7D-->`
 * 用 encodeURIComponent 而不是裸 JSON，避免备注里的 `-->` 截断注释。
 */
const NODE_META_RE = /\s*<!--xl:(.*?)-->\s*$/;

function splitNodeMeta(line: string): { text: string; meta?: MindNodeMeta } {
  const hit = NODE_META_RE.exec(line);
  if (!hit) return { text: line };
  const text = line.slice(0, hit.index);
  try {
    const parsed = JSON.parse(decodeURIComponent(hit[1])) as MindNodeMeta;
    return { text, meta: parsed };
  } catch {
    return { text };
  }
}

function nodeMetaSuffix(meta?: MindNodeMeta): string {
  if (!meta) return "";
  const clean = Object.fromEntries(
    Object.entries(meta).filter(([, value]) => value !== undefined && value !== "" && value !== null),
  ) as MindNodeMeta;
  if (!Object.keys(clean).length) return "";
  return " <!--xl:" + encodeURIComponent(JSON.stringify(clean)) + "-->";
}

export interface MindmapDocMeta {
  /** Mind Elixir 的摘要与自由箭头，节点 id 由路径生成，结构不变时可稳定回放。 */
  arrows?: unknown[];
  summaries?: unknown[];
  direction?: number;
}

const MAP_META_RE = /^<!--xl-map:(.*?)-->\s*$/m;

export function parseMindmapDocMeta(md: string): MindmapDocMeta | undefined {
  const hit = MAP_META_RE.exec(md);
  if (!hit) return undefined;
  try {
    return JSON.parse(decodeURIComponent(hit[1])) as MindmapDocMeta;
  } catch {
    return undefined;
  }
}

function mapMetaPrefix(meta?: MindmapDocMeta): string {
  if (!meta) return "";
  const clean = Object.fromEntries(
    Object.entries(meta).filter(([, value]) => value !== undefined && value !== null && (Array.isArray(value) ? value.length : true)),
  ) as MindmapDocMeta;
  if (!Object.keys(clean).length) return "";
  return "<!--xl-map:" + encodeURIComponent(JSON.stringify(clean)) + "-->\n";
}

/**
 * md → 节点森林。# 标题按级数定序；"- " 列表按缩进（2 空格一级）在
 * 最近标题下继续加深；普通文本行当作当前标题下的一级节点。围栏代码块跳过。
 */
export function parseMindmap(md: string): MindNode[] {
  const roots: MindNode[] = [];
  const stack: { node: MindNode; rank: number }[] = [];
  let headingRank = 0;
  let inFence = false;
  for (const rawLine of md.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    const { text: line, meta } = splitNodeMeta(rawLine);
    if (inFence || !line.trim() || /^\s*<!--/.test(line)) continue;
    const h = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    const li = /^(\s*)[-*+]\s+(.+)$/.exec(line);
    let node: MindNode;
    let rank: number;
    if (h) {
      rank = h[1].length;
      node = { text: h[2].trim(), kind: "heading", level: rank, children: [], ...(meta ? { meta } : {}) };
      headingRank = rank;
    } else if (li) {
      const indent = li[1].replace(/\t/g, "  ").length;
      rank = headingRank + 1 + Math.floor(indent / 2);
      node = { text: li[2].trim(), kind: "item", level: rank, children: [], ...(meta ? { meta } : {}) };
    } else {
      rank = headingRank + 1;
      node = { text: line.trim(), kind: "item", level: rank, children: [], ...(meta ? { meta } : {}) };
    }
    while (stack.length && stack[stack.length - 1].rank >= rank) stack.pop();
    if (stack.length) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
    stack.push({ node, rank });
  }
  return roots;
}

/** 节点树 → md（标题保持 # 级数，列表按树上嵌套深度每级 2 空格），与 parse 回环稳定 */
export function serializeMindmap(roots: MindNode[], docMeta?: MindmapDocMeta): string {
  const out: string[] = [];
  const walk = (node: MindNode, itemDepth: number): void => {
    const text = node.text.replace(/\r?\n/g, " ");
    const suffix = nodeMetaSuffix(node.meta);
    if (node.kind === "heading") {
      if (out.length) out.push("");
      out.push("#".repeat(node.level) + " " + text + suffix);
      for (const c of node.children) walk(c, 0);
    } else {
      out.push(" ".repeat(itemDepth * 2) + "- " + text + suffix);
      for (const c of node.children) walk(c, itemDepth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return mapMetaPrefix(docMeta) + out.join("\n") + "\n";
}

/**
 * 左向树布局（tidy tree）：同深度共用一列（列宽取该列可见最宽节点），
 * 父节点垂直居中于其可见子树块；collapsed 集合里的节点不展开子树。
 * 节点 id：根为 "0"/"1"…，子为 `${父id}.${第几个子}`——折叠与编辑都以 id 定位。
 */
export function layoutMindmap(roots: MindNode[], collapsed: Set<string> = new Set()): MindmapLayout {
  const nodes: PlacedNode[] = [];
  const edges: PlacedEdge[] = [];
  const visibleChildren = (n: MindNode, id: string) =>
    collapsed.has(id) ? [] : n.children.map((c, i) => ({ c, cid: `${id}.${i}` }));

  const maxW: number[] = [];
  const widthPass = (n: MindNode, id: string, depth: number): void => {
    maxW[depth] = Math.max(maxW[depth] ?? 0, mindmapNodeWidth(n.text));
    for (const k of visibleChildren(n, id)) widthPass(k.c, k.cid, depth + 1);
  };
  roots.forEach((r, i) => widthPass(r, String(i), 0));

  const colX: number[] = [];
  let acc = 0;
  for (let d = 0; d < maxW.length; d++) {
    colX[d] = acc;
    acc += maxW[d] + HGAP;
  }
  const width = maxW.length ? acc - HGAP : 0;

  let yCursor = 0;
  const place = (n: MindNode, id: string, depth: number, rootIndex: number, yTop: number) => {
    const kids = visibleChildren(n, id);
    const childCenters: number[] = [];
    let height = MINDMAP_NODE_H;
    if (kids.length) {
      let cur = yTop;
      for (const k of kids) {
        const r = place(k.c, k.cid, depth + 1, rootIndex, cur);
        childCenters.push(r.cy);
        cur += r.height + VGAP;
      }
      height = Math.max(MINDMAP_NODE_H, cur - VGAP - yTop);
    }
    const cy = childCenters.length
      ? (childCenters[0] + childCenters[childCenters.length - 1]) / 2
      : yTop + MINDMAP_NODE_H / 2;
    const x = colX[depth];
    const w = mindmapNodeWidth(n.text);
    nodes.push({
      id,
      text: n.text,
      x,
      y: cy - MINDMAP_NODE_H / 2,
      w,
      h: MINDMAP_NODE_H,
      depth,
      childCount: n.children.length,
      collapsed: kids.length === 0 && n.children.length > 0,
      rootIndex,
    });
    kids.forEach((k, i) => {
      edges.push({
        id: `${id}->${k.cid}`,
        x1: x + w,
        y1: cy,
        x2: colX[depth + 1],
        y2: childCenters[i],
      });
    });
    return { height, cy };
  };
  roots.forEach((r, i) => {
    const g = place(r, String(i), 0, i, yCursor);
    yCursor += g.height + RGAP;
  });
  const height = roots.length ? yCursor - RGAP : 0;
  return { nodes, edges, width, height };
}

/** 按布局 id 在森林里定位节点（id 规则与 layoutMindmap 一致） */
export function findMindNode(roots: MindNode[], id: string): MindNode | null {
  const parts = id.split(".").map(Number);
  if (!parts.length || Number.isNaN(parts[0]) || parts[0] >= roots.length) return null;
  let node = roots[parts[0]];
  for (let i = 1; i < parts.length; i++) {
    node = node.children[parts[i]];
    if (!node) return null;
  }
  return node;
}

/** 不可变地替换指定 id 节点的文本，返回新森林（找不到原样返回） */
export function renameMindNode(roots: MindNode[], id: string, text: string): MindNode[] {
  const parts = id.split(".").map(Number);
  if (!parts.length || Number.isNaN(parts[0])) return roots;
  const replaceAt = (n: MindNode, index: number): MindNode => {
    if (index === parts.length - 1) return { ...n, text };
    return { ...n, children: n.children.map((c, i) => (i === parts[index + 1] ? replaceAt(c, index + 1) : c)) };
  };
  if (parts[0] >= roots.length) return roots;
  return roots.map((r, i) => (i === parts[0] ? replaceAt(r, 0) : r));
}
