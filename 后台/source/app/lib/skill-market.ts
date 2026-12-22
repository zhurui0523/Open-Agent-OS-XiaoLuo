/**
 * 技能市场（SKILL.md 轻量流通层）。
 * 与 packages 重体系分离：文件式直存 .data/brain-workspace/.market，
 * 仅官方内置与管理员上架条目对外可见；安装/读取共用同一套 SKILL.md frontmatter 契约。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { seedOfficialMarket, OFFICIAL_PUBLISHER_ID } from "./seed-skills";
import {
  WORKSPACE_ROOT,
  brainWorkspaceRoot,
  sanitizeOwner,
} from "./workspace-paths";

const MARKET_ROOT = path.join(WORKSPACE_ROOT, ".market");
const SKILL_MARKET_NAME_RE = /^(?!\.)(?!.*\.\.)[^/\\:*?"<>|\r\n]{1,64}$/;
const SKILL_FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export interface SkillMarketListing {
  name: string;
  description: string;
  publisherId: string;
  publisherName: string;
  publishedAt: string;
  localCopy: boolean;
}

interface MarketMeta {
  publisherName?: string;
  publishedAt?: string;
  publisherId?: string;
  publishedByAdmin?: boolean;
}

function parseSkillFrontmatter(raw: string): { name: string; description: string; body: string } {
  const m = raw.match(SKILL_FRONTMATTER_RE);
  if (!m) throw new Error("SKILL.md 缺少 frontmatter（--- name/description ---）");
  const pick = (key: string) => {
    const hit = m[1].match(new RegExp("^" + key + ":\\s*(.+)$", "m"));
    return hit ? hit[1].trim() : "";
  };
  return { name: pick("name"), description: pick("description"), body: (m[2] ?? "").trim() };
}

async function readMeta(dir: string): Promise<MarketMeta> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as MarketMeta)
      : {};
  } catch {
    return {};
  }
}

async function readSkillBrief(dir: string, fallbackName: string) {
  try {
    const parsed = parseSkillFrontmatter(await fs.readFile(path.join(dir, "SKILL.md"), "utf8"));
    return { description: parsed.description, displayName: parsed.name || fallbackName };
  } catch {
    return { description: "", displayName: fallbackName };
  }
}

/** 浏览技能市场：仅返回官方种子与管理员上架条目；mine 只影响 localCopy 判定 */
export async function listSkillMarket(mine: string): Promise<SkillMarketListing[]> {
  const rows: SkillMarketListing[] = [];
  await seedOfficialMarket(MARKET_ROOT).catch(() => {});
  let publishers: string[] = [];
  try {
    publishers = await fs.readdir(MARKET_ROOT);
  } catch {
    return rows;
  }
  for (const owner of publishers.slice(0, 60)) {
    const ownerDir = path.join(MARKET_ROOT, owner);
    let skills: string[] = [];
    try {
      skills = await fs.readdir(ownerDir);
    } catch {
      continue;
    }
    for (const skillName of skills.slice(0, 60)) {
      const dir = path.join(ownerDir, skillName);
      const meta = await readMeta(dir);
      // 普通用户旧共享目录不再进入商城
      if (owner !== OFFICIAL_PUBLISHER_ID && meta.publishedByAdmin !== true) continue;
      const brief = await readSkillBrief(dir, skillName);
      let localCopy = false;
      try {
        await fs.access(path.join(brainWorkspaceRoot(mine), "skills", skillName, "SKILL.md"));
        localCopy = true;
      } catch { /* 未安装 */ }
      rows.push({
        name: skillName,
        description: brief.description,
        publisherId: meta.publisherId ?? owner,
        publisherName: meta.publisherName ?? brief.displayName,
        publishedAt: meta.publishedAt ?? "",
        localCopy,
      });
    }
  }
  rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return rows;
}

/** 读取：返回共享技能库某条 listing 的 SKILL.md 正文 */
export async function readSkillListingContent(publisherId: string, skillName: string): Promise<string> {
  const name = (skillName || "").trim();
  if (!SKILL_MARKET_NAME_RE.test(name)) throw new Error("技能名非法");
  const owner = sanitizeOwner(publisherId);
  const source = path.join(MARKET_ROOT, owner, name, "SKILL.md");
  const raw = await fs.readFile(source, "utf8").catch(() => "");
  if (!raw) throw new Error("共享技能库中不存在该技能（可能已被发布者下架）");
  return raw;
}

/** 安装：市场 SKILL.md → 本人工作区 skills/<name>/；本地已有同名拒绝 */
export async function installSkillFromMarket(
  userId: string,
  publisherId: string,
  skillName: string,
): Promise<void> {
  const name = (skillName || "").trim();
  if (!SKILL_MARKET_NAME_RE.test(name)) throw new Error("技能名非法");
  const owner = sanitizeOwner(publisherId);
  const source = path.join(MARKET_ROOT, owner, name, "SKILL.md");
  const raw = await fs.readFile(source, "utf8").catch(() => "");
  if (!raw) throw new Error("市场中不存在该技能（可能已被发布者下架）");
  const targetDir = path.join(brainWorkspaceRoot(userId), "skills", name);
  try {
    await fs.access(path.join(targetDir, "SKILL.md"));
    throw new Error("本地已存在同名技能 skills/" + name + "，请先改名或删除后再安装");
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("本地已存在")) throw e;
  }
  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(path.join(targetDir, "SKILL.md"), raw, "utf8");
}

export interface AdminSkillMarketListing {
  name: string;
  description: string;
  publisherId: string;
  publisherName: string;
  publishedAt: string;
  official: boolean;
}

/** 管理员视角：列出 .market 下所有条目（含历史普通用户目录），供商城管理确认/下架 */
export async function listAdminSkillMarket(): Promise<AdminSkillMarketListing[]> {
  await seedOfficialMarket(MARKET_ROOT).catch(() => {});
  const rows: AdminSkillMarketListing[] = [];
  let owners: string[] = [];
  try {
    owners = await fs.readdir(MARKET_ROOT);
  } catch {
    return rows;
  }
  for (const owner of owners.slice(0, 120)) {
    const ownerDir = path.join(MARKET_ROOT, owner);
    let skills: string[] = [];
    try {
      skills = await fs.readdir(ownerDir);
    } catch {
      continue;
    }
    for (const skillName of skills.slice(0, 120)) {
      const dir = path.join(ownerDir, skillName);
      const meta = await readMeta(dir);
      const brief = await readSkillBrief(dir, skillName);
      const official = owner === OFFICIAL_PUBLISHER_ID;
      rows.push({
        name: skillName,
        description: brief.description,
        publisherId: meta.publisherId ?? owner,
        publisherName: meta.publisherName ?? (official ? "小逻官方" : brief.displayName),
        publishedAt: meta.publishedAt ?? "",
        official,
      });
    }
  }
  rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return rows;
}

/** 管理员上架 Skill 到文件式技能商城（写入 .market/<adminId>/<name>） */
export async function publishAdminSkillMarket(input: {
  adminId: string;
  adminName: string;
  name: string;
  description: string;
  body: string;
  modality?: string;
}): Promise<{ name: string; publisherId: string }> {
  const name = input.name.trim();
  if (!SKILL_MARKET_NAME_RE.test(name)) {
    throw new Error("技能名称不合法（1-64 字符，不能包含路径分隔符或特殊符号）");
  }
  const owner = sanitizeOwner(input.adminId);
  const dir = path.join(MARKET_ROOT, owner, name);
  const description = input.description.replace(/\r?\n/g, " ").trim().slice(0, 200);
  const modality = (input.modality || "text").trim();
  const md =
    "---\n" +
    "name: " + name + "\n" +
    "description: " + description + "\n" +
    "modality: " + modality + "\n" +
    "---\n\n" +
    input.body.trim() +
    "\n";
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "SKILL.md"), md, "utf8");
  await fs.writeFile(
    path.join(dir, "meta.json"),
    JSON.stringify({
      publisherId: input.adminId,
      publisherName: input.adminName || "系统管理员",
      publishedAt: new Date().toISOString(),
      publishedByAdmin: true,
    }),
    "utf8",
  );
  return { name, publisherId: input.adminId };
}

/** 管理员下架 Skill：删除商城目录，已安装到用户工作区的副本不受影响 */
export async function unpublishAdminSkillMarket(
  publisherId: string,
  skillName: string,
): Promise<{ removed: boolean }> {
  const name = (skillName || "").trim();
  if (!SKILL_MARKET_NAME_RE.test(name)) throw new Error("技能名非法");
  const owner = sanitizeOwner(publisherId);
  if (owner === OFFICIAL_PUBLISHER_ID || publisherId === OFFICIAL_PUBLISHER_ID) {
    throw new Error("官方内置 Skill 不可下架");
  }
  const dir = path.join(MARKET_ROOT, owner, name);
  try {
    await fs.rm(dir, { recursive: true, force: true });
    return { removed: true };
  } catch {
    return { removed: false };
  }
}