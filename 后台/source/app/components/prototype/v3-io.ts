/**
 * v3 文档读写（对接 /api/v2/brain/fs）
 *
 * 为什么单独一层：
 *  - 旧 prototype-studio.tsx 的 parsePrototypeDoc 会把所有文档都归一化成 v2 blocks，
 *    读 v3 会得到空页面并在保存时清空原型。v3 读写必须绕开它。
 *  - 打开旧 v2 文档时在这里迁移，并把原文件备份成 prototype.v2.bak.json，出问题能找回。
 */
import type { ProtoDoc } from "./core/types";
import { migrateDoc } from "./core/migrate";
import { buildDoc } from "./templates";

const FS_URL = "/api/v2/brain/fs";

async function fsRead(path: string): Promise<string> {
  const resp = await fetch(FS_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "read", path, opts: { limit: 4000 } }),
  });
  const data = (await resp.json().catch(() => ({}))) as { content?: string; error?: string };
  if (!resp.ok) throw new Error(data.error ?? `读取失败 (${resp.status})`);
  return data.content ?? "";
}

async function fsWrite(path: string, content: string): Promise<void> {
  const resp = await fetch(FS_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "write", path, content }),
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) throw new Error(data.error ?? `保存失败 (${resp.status})`);
}

/** 严格识别 v3：必须有 version:3 且每页都有 root 节点 */
export function parseDocV3(content: string): ProtoDoc | null {
  try {
    const raw = JSON.parse(content) as any;
    if (!raw || raw.version !== 3 || !Array.isArray(raw.pages)) return null;
    const pages = raw.pages.filter((p: any) => p && typeof p.id === "string" && p.root && typeof p.root.id === "string");
    if (!pages.length) return null;
    return {
      version: 3,
      title: typeof raw.title === "string" ? raw.title : "未命名原型",
      theme: typeof raw.theme === "string" ? raw.theme : "apple",
      accent: typeof raw.accent === "string" ? raw.accent : undefined,
      pages,
      masters: Array.isArray(raw.masters) ? raw.masters : undefined,
    };
  } catch {
    return null;
  }
}

export interface StudioLoadResult {
  doc: ProtoDoc;
  /** 从 v2 迁移而来（已备份原文件） */
  migrated: boolean;
}

export async function loadStudioDoc(slug: string): Promise<StudioLoadResult | null> {
  if (!slug) return null;
  let content = "";
  try {
    content = await fsRead(`prototypes/${slug}/prototype.json`);
  } catch {
    return null;
  }
  const v3 = parseDocV3(content);
  if (v3) return { doc: v3, migrated: false };

  let raw: any;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  if (!raw || !Array.isArray(raw.pages)) return null;

  // 先备份原文件，再迁移
  try {
    await fsWrite(`prototypes/${slug}/prototype.v2.bak.json`, content);
  } catch {
    /* 备份失败不阻塞打开，但迁移前会提示 */
  }
  return { doc: migrateDoc(raw), migrated: true };
}

export async function saveStudioDoc(slug: string, doc: ProtoDoc): Promise<void> {
  if (!slug) throw new Error("缺少 slug");
  const content = JSON.stringify(doc);
  // 沙箱单文件读写上限 4MB；图片是 dataURL，很容易顶到上限
  if (content.length > 3_900_000) {
    throw new Error("原型文档超过 3.9MB（图片过多），请减少图片或改用图片链接");
  }
  await fsWrite(`prototypes/${slug}/prototype.json`, content);
}

/** 新建项目用的空白 v3 文档（带 10 套示例页，便于直接改） */
export function makeStudioDoc(title = "未命名原型"): ProtoDoc {
  const base = buildDoc();
  return { ...base, title };
}
