/**
 * 能力库/商城共用的轻量类型守卫、标签与 SKILL.md 序列化辅助。
 * 拆分自 capabilities-view.tsx，供能力库与 MarketplacePanel 共同引用。
 */

import { Braces, Cpu, PanelsTopLeft, Server } from "lucide-react";
import type {
  Capability,
  InstalledPackage,
  MarketplacePackage,
  MediaPluginType,
  NodeKind,
} from "../types";
export const packageTypeLabel = {
  skill: "SKILL",
  agent: "Agent",
  workflow: "Workflow",
  plugin: "插件",
  "model-provider": "模型 Provider",
  adapter: "Adapter",
};

/** 版本比较：集市最新版是否比本地新（1.10.0 比 1.9.9 新） */
export function isNewerVersion(next: string, current: string) {
  const parse = (value: string) =>
    String(value || "")
      .split(/[.-]/)
      .map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(next);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return false;
}

export const runtimeMeta = {
  declarative: { label: "声明式", icon: Braces },
  "sandbox-ui": { label: "iframe 沙盒", icon: PanelsTopLeft },
  "remote-api": { label: "远程 API", icon: Server },
  "isolated-worker": { label: "隔离 Worker", icon: Cpu },
};


export const skillTypeLabel: Record<NodeKind, string> = {
  text: "文本",
  image: "图片",
  video: "视频",
  audio: "音频",
  document: "文档",
};

export const skillTypeOrder: NodeKind[] = [
  "text",
  "image",
  "video",
  "audio",
  "document",
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNodeKind(value: unknown): value is NodeKind {
  return skillTypeOrder.includes(value as NodeKind);
}

// 物种合一：SKILL.md 双通道文件操作模块级入口（组件与 SkillBuilderDialog 共用）
export async function skillFileAction(
  action: "read" | "write" | "delete",
  path: string,
  content?: string,
): Promise<{ ok: boolean; error?: string; content?: string }> {
  const bridge = (
    window as unknown as {
      xiaoluoDesktop?: {
        fsAction?: (payload: unknown) => Promise<{ error?: string; content?: string }>;
      };
    }
  ).xiaoluoDesktop;
  if (bridge && typeof bridge.fsAction === "function") {
    const res = await bridge.fsAction({ action, path, content, mode: "default" });
    if (res.error) return { ok: false, error: res.error };
    return { ok: true, content: res.content };
  }
  try {
    const resp = await fetch("/api/v2/brain/fs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, path, content, mode: "default" }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      error?: string;
      content?: string;
    };
    if (!resp.ok) return { ok: false, error: data.error ?? "文件操作失败" };
    return { ok: true, content: data.content };
  } catch (reason) {
    return { ok: false, error: reason instanceof Error ? reason.message : "文件操作失败" };
  }
}

/** SKILL.md 序列化（frontmatter + 正文）：文件与注册表投影共用同一契约 */
export function skillMarkdownOf(
  name: string,
  description: string,
  modality: string,
  body: string,
) {
  return (
    "---\nname: " +
    name +
    "\ndescription: " +
    description.replace(/\r?\n/g, " ").slice(0, 200) +
    "\nmodality: " +
    (modality || "text") +
    "\n---\n\n" +
    body.trim() +
    "\n"
  );
}

export function getSkillTypeLabels(
  item: InstalledPackage | MarketplacePackage,
  capabilities: Capability[],
) {
  const modalities = new Set<NodeKind>();
  const contributes = isRecord(item.manifest?.contributes)
    ? item.manifest.contributes
    : null;
  const skills = contributes && Array.isArray(contributes.skills)
    ? contributes.skills
    : [];

  skills.forEach((skill) => {
    if (isRecord(skill) && isNodeKind(skill.modality)) {
      modalities.add(skill.modality);
    }
  });

  capabilities.forEach((capability) => {
    if (
      capability.packageId === item.id &&
      capability.contributionType === "skill" &&
      isNodeKind(capability.modality)
    ) {
      modalities.add(capability.modality);
    }
  });

  if ("nodeContributions" in item) {
    item.nodeContributions?.forEach((contribution) => {
      if (isNodeKind(contribution.modality)) {
        modalities.add(contribution.modality);
      }
    });
  }

  const labels = skillTypeOrder
    .filter((modality) => modalities.has(modality))
    .map((modality) => skillTypeLabel[modality]);

  return labels.length ? labels : ["未标注类型"];
}


export const mediaPluginTypeLabel: Record<MediaPluginType, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
};
