import type { ProtoDoc, ProtoPage } from "./types";
import { cloneWithNewIds, uid } from "./tree";
import { createNode } from "../registry";

/** 页面级操作：新增 / 复制 / 删除。都是纯函数，方便单测。 */

export function blankPage(name = "新页面", width = 1280, height = 800): ProtoPage {
  const root = createNode("frame");
  root.name = "页面";
  root.style = { bg: "bg", padding: 28, gap: 18 };
  root.layout = { mode: "stack", direction: "column" };
  root.children = [];
  return { id: `p_${uid()}`, name, width, height, root };
}

export function duplicatePage(page: ProtoPage, nameSuffix = " 副本"): ProtoPage {
  const copy = cloneWithNewIds(page.root);
  copy.name = page.name;
  return {
    id: `p_${uid()}`,
    name: `${page.name}${nameSuffix}`,
    width: page.width,
    height: page.height,
    root: copy,
  };
}

/** 在 index 之后插入；index 非法时追加到末尾 */
export function insertPage(doc: ProtoDoc, page: ProtoPage, afterIndex?: number): ProtoDoc {
  const pages = [...doc.pages];
  const at = afterIndex == null || afterIndex < 0 || afterIndex >= pages.length ? pages.length : afterIndex + 1;
  pages.splice(at, 0, page);
  return { ...doc, pages };
}

/** 删页；只剩一页时拒绝（返回 null） */
export function removePage(doc: ProtoDoc, index: number): ProtoDoc | null {
  if (doc.pages.length <= 1) return null;
  const pages = doc.pages.filter((_, i) => i !== index);
  return { ...doc, pages };
}

/** 换序：把 from 挪到 to（用于页签拖动/左右移） */
export function reorderPages(doc: ProtoDoc, from: number, to: number): ProtoDoc {
  if (from === to || from < 0 || to < 0 || from >= doc.pages.length || to >= doc.pages.length) return doc;
  const pages = [...doc.pages];
  const [moved] = pages.splice(from, 1);
  pages.splice(to, 0, moved);
  return { ...doc, pages };
}
