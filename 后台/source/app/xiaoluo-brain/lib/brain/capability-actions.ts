import { skillManifestFromMarkdown } from "../../../lib/skill-markdown";

export interface CapabilityAttachmentRef {
  id?: string;
  name: string;
  kind: string;
  uri: string;
  previewUrl?: string;
}

export type CapabilityAction =
  | {
      type: "create-skill";
      brief: string;
      name?: string;
      fromTask?: boolean;
    }
  | {
      type: "create-agent";
      brief: string;
      name?: string;
      fromTask?: boolean;
    }
  | {
      type: "create-app";
      brief: string;
      name?: string;
      fromTask?: boolean;
    }
  | {
      type: "import";
      files: CapabilityAttachmentRef[];
      githubUrl?: string;
    };

const SYSTEM_MARKERS = [
  "\n\n【目标合同",
  "\n\n【记忆引用】",
  "\n\n【外部工具引用】",
  "\n\n【附件】",
];

/** 去掉对话器在发送前注入的工作合同/引用块，只保留老板原话 */
export function stripInjectedPrompt(text: string) {
  let clean = text;
  for (const marker of SYSTEM_MARKERS) {
    const index = clean.indexOf(marker);
    if (index >= 0) clean = clean.slice(0, index);
  }
  return clean.trim();
}

const prefix = "(?:请)?\\s*(?:帮我|给我)?\\s*";
  const skillPattern = new RegExp(
    `^${prefix}(?:创建|新建|生成|制作|做|写)(?:一个|个)?\\s*(?:新的?)?[^。！？\\n]{0,60}?(?:skill|技能)`,
    "i",
  );
  const agentPattern = new RegExp(
    `^${prefix}(?:创建|新建|生成|做|搭|写)(?:一个|个)?\\s*(?:新的?)?[^。！？\\n]{0,60}?(?:agent|智能体)`,
    "i",
  );
  const appPattern = new RegExp(
    `^${prefix}(?:创建|新建|生成|做|开发|搭)(?:一个|个)?\\s*(?:新的?)?[^。！？\\n]{0,60}?(?:应用|app)(?:\\b|$|[，。,.!！?])`,
    "i",
  );
const IMPORT_INTENT =
  /(导入|安装|import|install|package|包|上传)/i;
const PACKAGE_EXT = /\.(xlpkg|zip|md|json)$/i;

function deriveName(clean: string) {
  const withoutCommand = clean
    .replace(/^\/[^\s]+\s*/i, "")
    .replace(
      /^(?:请)?\s*(?:帮我|给我)?\s*(?:创建|新建|生成|制作|做|写|开发|搭)(?:一个|个)?\s*(?:新的?)?\s*/i,
      "",
    )
    .trim();
  const firstClause = withoutCommand.split(/[：:，,。.!！?\n]/)[0]?.trim() ?? "";
  const name = firstClause
    .replace(/\s*(skill|agent|app|应用|技能|智能体)\s*$/i, "")
    .trim();
  if (!name || name.length > 18) return undefined;
  if (/^(用于|用来|能够|可以|可|能|帮助|帮我|自动|负责|对|把|将|根据|通过|能帮)/.test(name)) {
    return undefined;
  }
  return name;
}

function explicitCommand(clean: string) {
  const match =
    /^\/(create-skill|create-agent|create-app|import|创建技能|创建智能体|创建应用|导入)(?:\s+([\s\S]*))?$/i.exec(
      clean,
    );
  if (!match) return null;
  const command = match[1].toLowerCase();
  const rest = (match[2] ?? "").trim();
  if (command === "create-skill" || command === "创建技能") {
    return { type: "create-skill" as const, brief: rest };
  }
  if (command === "create-agent" || command === "创建智能体") {
    const fromTask = /(--from-task|当前任务|刚才任务)/i.test(rest);
    return {
      type: "create-agent" as const,
      brief: fromTask ? "" : rest,
      fromTask,
    };
  }
  if (command === "create-app" || command === "创建应用") {
    return { type: "create-app" as const, brief: rest };
  }
  return { type: "import" as const, files: [], githubUrl: rest || undefined };
}

function pickImportFiles(attachments: CapabilityAttachmentRef[], clean: string) {
  const wantsImport = IMPORT_INTENT.test(clean);
  return attachments.filter((file) => {
    if (!PACKAGE_EXT.test(file.name)) return false;
    if (/\.xlpkg$/i.test(file.name)) return true;
    if (!wantsImport) return false;
    if (/\.zip$/i.test(file.name)) return true;
    if (/\.json$/i.test(file.name)) return true;
    if (/\.md$/i.test(file.name)) {
      return /(^|[\\/])skill\.md$/i.test(file.name) || wantsImport;
    }
    return false;
  });
}

/** 判断一句话是不是能力创建/导入指令；不是则返回 null，继续走普通对话 */
export function parseCapabilityAction(
  text: string,
  attachments: CapabilityAttachmentRef[] = [],
): CapabilityAction | null {
  const clean = stripInjectedPrompt(text);
  if (!clean && !attachments.length) return null;

  const command = explicitCommand(clean);
  if (command) {
    if (command.type === "import") {
      const files = pickImportFiles(attachments, clean);
      if (!files.length) {
        const url = /https:\/\/github\.com\/\S+/i.exec(clean)?.[0];
        return { type: "import", files: [], githubUrl: url };
      }
      return { type: "import", files };
    }
    return command;
  }

  const importFiles = pickImportFiles(attachments, clean);
  if (importFiles.length) return { type: "import", files: importFiles };

  if (
    /(导入|安装)(?:一个|个)?\s*(?:package|包|插件包|技能包|应用包|压缩包)/i.test(
      clean,
    )
  ) {
    return { type: "import", files: [] };
  }

  if (
    /(?:把|将)?(?:当前|刚才|以上|这个|最近的)?任务.*(?:沉淀|封装|创建|变成|转成).*(?:agent|智能体)/i.test(
      clean,
    ) ||
    /(?:沉淀|封装|转|创建|变)(?:为|成)(?:一个|个)?\s*(?:agent|智能体)/i.test(clean)
  ) {
    return { type: "create-agent", brief: "", name: deriveName(clean), fromTask: true };
  }
  if (agentPattern.test(clean)) {
    return {
      type: "create-agent",
      brief: clean,
      name: deriveName(clean),
    };
  }

  if (
    skillPattern.test(clean) ||
    /^(?:请)?\s*(?:帮我|给我)?\s*(?:把|将).*(?:沉淀|封装|保存)(?:为|成)(?:一个|个)?\s*(?:skill|技能)/i.test(
      clean,
    )
  ) {
    return {
      type: "create-skill",
      brief: clean,
      name: deriveName(clean),
    };
  }

  if (
    appPattern.test(clean) ||
    /^(?:请)?\s*(?:帮我|给我)?\s*(?:把|将).*(?:做成|变成|沉淀为)(?:一个|个)?\s*(?:应用|app)/i.test(
      clean,
    )
  ) {
    return {
      type: "create-app",
      brief: clean,
      name: deriveName(clean),
    };
  }

  return null;
}

function resolveAttachmentUrl(attachment: CapabilityAttachmentRef) {
  const raw = (attachment.previewUrl || attachment.uri || "").trim();
  const match = /^asset:\/\/workspace\/(.+)$/.exec(raw);
  if (match) {
    return `/api/v2/files/content?assetId=${encodeURIComponent(match[1])}`;
  }
  return raw;
}

async function readError(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  return payload.error || payload.message || `${fallback} (${response.status})`;
}

async function postJson<T>(url: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await readError(response, fallback));
  return (await response.json().catch(() => ({}))) as T;
}

function bumpPatch(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return "1.0.0";
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function notifyRegistryChanged(skillChanged: boolean) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("xiaoluo:registry-changed"));
  if (skillChanged) window.dispatchEvent(new Event("xiaoluo:skills-changed"));
}

async function importArchiveFile(workspaceId: string, attachment: CapabilityAttachmentRef) {
  const url = resolveAttachmentUrl(attachment);
  if (!url) throw new Error(`附件「${attachment.name}」缺少内容地址`);
  const fileResponse = await fetch(url, { credentials: "include" });
  if (!fileResponse.ok) {
    throw new Error(`读取附件「${attachment.name}」失败 (${fileResponse.status})`);
  }
  const blob = await fileResponse.blob();
  const file = new File([blob], attachment.name, {
    type: blob.type || "application/octet-stream",
  });
  const form = new FormData();
  form.set("workspaceId", workspaceId);
  form.set("file", file);
  form.set("accessScope", "personal");
  const response = await fetch("/api/v2/packages/import/archive", {
    method: "POST",
    credentials: "include",
    body: form,
  });
  if (!response.ok) {
    throw new Error(await readError(response, "Package 导入失败"));
  }
  return (await response.json().catch(() => ({}))) as {
    status?: string;
    action?: string;
    package?: { name?: string; packageType?: string; version?: string };
    source?: { executionReady?: boolean; compatibility?: { projectTypeLabel?: string } };
  };
}

async function importManifestOrSkillMarkdown(
  workspaceId: string,
  attachment: CapabilityAttachmentRef,
) {
  const url = resolveAttachmentUrl(attachment);
  if (!url) throw new Error(`附件「${attachment.name}」缺少内容地址`);
  const fileResponse = await fetch(url, { credentials: "include" });
  if (!fileResponse.ok) {
    throw new Error(`读取附件「${attachment.name}」失败 (${fileResponse.status})`);
  }
  const content = await fileResponse.text();
  let manifest: Record<string, unknown>;
  if (/\.md$/i.test(attachment.name)) {
    const frontmatter = /^---\s*\n([\s\S]*?)\n---/.exec(content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"))?.[1] ?? "";
    const hasSkillHeader = /\bname\s*:/.test(frontmatter) && /\bdescription\s*:/.test(frontmatter);
    if (!hasSkillHeader && !/(^|[\\/])skill\.md$/i.test(attachment.name)) {
      throw new Error("这个 Markdown 不是可导入的 SKILL.md（缺少 name/description 头部）");
    }
    const parsed = skillManifestFromMarkdown(content, attachment.name);
    manifest = parsed as unknown as Record<string, unknown>;
    manifest.access = { scope: "workspace" };
    const registry = await fetch(
      `/api/v2/registry?workspaceId=${encodeURIComponent(workspaceId)}`,
      { credentials: "include" },
    )
      .then((resp) => resp.json().catch(() => ({})))
      .catch(() => ({}));
    const existing = ((registry as { packages?: Array<{ id?: string; packageKey?: string; version?: string }> })
      .packages ?? []).find(
      (pkg) => pkg.id === manifest.id || pkg.packageKey === manifest.id,
    );
    if (existing?.version) manifest.version = bumpPatch(existing.version);
  } else {
    try {
      manifest = JSON.parse(content) as Record<string, unknown>;
    } catch {
      throw new Error("JSON 文件不是有效的 Package Manifest");
    }
    if (!manifest || typeof manifest !== "object" || !manifest.id || !manifest.type) {
      throw new Error("JSON 文件缺少 Package Manifest 的 id/type 字段");
    }
    if (!manifest.access || typeof manifest.access !== "object") {
      manifest.access = { scope: "personal" };
    }
  }
  const result = await postJson<{
    action?: string;
    package?: { name?: string; packageType?: string; version?: string };
  }>(
    "/api/v2/packages",
    { workspaceId, manifest },
    "Package 导入失败",
  );
  return result;
}

async function createSkill(
  workspaceId: string,
  action: Extract<CapabilityAction, { type: "create-skill" }>,
) {
  const task = action.brief.trim();
  if (!task) throw new Error("请描述要创建的 Skill 要完成什么任务。");
  const data = await postJson<{
    skill?: { name?: string; version?: string; packageId?: string };
  }>(
    "/api/v2/dce/generate-skill",
    {
      workspaceId,
      task,
      ...(action.name ? { name: action.name } : {}),
    },
    "Skill 创建失败",
  );
  notifyRegistryChanged(true);
  const name = data.skill?.name || action.name || "新 Skill";
  const version = data.skill?.version || "1.0.0";
  return `已创建 Skill「${name}」v${version}\n\n它已安装到能力库，可在「能力库 → 技能」查看，或在对话里用 /名称 调用。`;
}

async function createAgent(
  workspaceId: string,
  action: Extract<CapabilityAction, { type: "create-agent" }>,
  recentContext: string,
) {
  const task = action.fromTask
    ? `请根据以下当前任务过程，沉淀一个可复用的专业智能体，明确职责、工作步骤和输出要求：\n${recentContext || action.brief}`
    : action.brief.trim();
  if (!task.trim()) throw new Error("请描述这个 Agent 的职责，或在有任务上下文时再说一次。");
  const data = await postJson<{
    agent?: { name?: string; version?: string; packageId?: string };
  }>(
    "/api/v2/dce/generate-agent",
    {
      workspaceId,
      task,
      ...(action.name ? { name: action.name } : {}),
    },
    "Agent 创建失败",
  );
  notifyRegistryChanged(false);
  const name = data.agent?.name || action.name || "新智能体";
  const version = data.agent?.version || "1.0.0";
  return `已创建智能体「${name}」v${version}\n\n它已安装到能力库，可在「能力库 → 智能体」启动、停止或运行任务。`;
}

async function createApp(
  workspaceId: string,
  action: Extract<CapabilityAction, { type: "create-app" }>,
) {
  const brief = action.brief.trim();
  if (!brief) throw new Error("请描述要创建的应用要完成什么。");
  const created = await postJson<{
    run?: {
      id: string;
      status: string;
      error?: string;
      spec?: { name?: string };
      manifest?: { name?: string };
      publish?: { packageKey?: string; version?: string; appId?: string };
    };
  }>(
    "/api/v2/factory",
    { workspaceId, kind: "app", brief },
    "应用创建失败",
  );
  let run = created.run;
  if (!run) throw new Error("Factory 未返回应用创建结果");
  if (run.status === "failed") {
    throw new Error(run.error || "应用创建失败");
  }
  if (run.status === "awaiting_approval" || run.status === "approved") {
    if (run.status === "awaiting_approval") {
      const approved = await postJson<{ run?: typeof run }>(
        `/api/v2/factory/${encodeURIComponent(run.id)}/action`,
        { workspaceId, action: "approve", note: "对话式创建自动确认" },
        "应用审批失败",
      );
      run = approved.run ?? run;
    }
    if (run.status === "approved") {
      const published = await postJson<{ run?: typeof run }>(
        `/api/v2/factory/${encodeURIComponent(run.id)}/action`,
        { workspaceId, action: "publish" },
        "应用发布失败",
      );
      run = published.run ?? run;
    }
  }
  if (run.status !== "published") {
    throw new Error(run.error || `应用尚未发布（当前状态：${run.status}）`);
  }
  notifyRegistryChanged(false);
  const name = run.manifest?.name || run.spec?.name || action.name || "新应用";
  const version = run.publish?.version || "1.0.0";
  return `已创建应用「${name}」v${version}\n\n应用已安装并启动，可在「能力库 → 应用」打开或管理。`;
}

export async function runCapabilityAction(input: {
  workspaceId: string;
  action: CapabilityAction;
  recentContext?: string;
}): Promise<string> {
  const { workspaceId, action } = input;
  if (!workspaceId) throw new Error("缺少工作区信息，无法执行能力操作");

  if (action.type === "create-skill") {
    return createSkill(workspaceId, action);
  }
  if (action.type === "create-agent") {
    return createAgent(workspaceId, action, input.recentContext?.trim() ?? "");
  }
  if (action.type === "create-app") {
    return createApp(workspaceId, action);
  }

  // import
  if (action.githubUrl) {
    const result = await postJson<{
      status?: string;
      package?: { name?: string; packageType?: string; version?: string };
      source?: { executionReady?: boolean; compatibility?: { projectTypeLabel?: string } };
      error?: string;
    }>(
      "/api/v2/packages/import/github",
      {
        workspaceId,
        url: action.githubUrl,
        accessScope: "personal",
      },
      "GitHub Package 导入失败",
    );
    if (result.status === "needs_adaptation") {
      throw new Error("仓库需要完成插件适配后才能安装");
    }
    notifyRegistryChanged(result.package?.packageType === "skill");
    const name = result.package?.name || action.githubUrl;
    return `已导入「${name}」\n\n可在「能力库」查看并启用。`;
  }
  if (!action.files.length) {
    throw new Error(
      "请把 .xlpkg / .zip / SKILL.md / manifest.json 文件附在消息里，并说“导入这个包”。",
    );
  }
  const lines: string[] = [];
  let skillChanged = false;
  for (const file of action.files) {
    if (/\.(xlpkg|zip)$/i.test(file.name)) {
      const result = await importArchiveFile(workspaceId, file);
      const name = result.package?.name || file.name;
      const actionLabel = result.action === "updated" ? "更新" : "导入";
      const typeLabel = result.package?.packageType || "Package";
      const extra =
        result.source?.executionReady === false
          ? "；源码已导入，配置隔离运行环境后即可启用"
          : "";
      lines.push(`已${actionLabel}「${name}」（${typeLabel}）${extra}。`);
      if (typeLabel === "skill") skillChanged = true;
    } else {
      const result = await importManifestOrSkillMarkdown(workspaceId, file);
      const name = result.package?.name || file.name;
      const actionLabel = result.action === "updated" ? "更新" : "导入";
      const typeLabel = result.package?.packageType || "Package";
      lines.push(`已${actionLabel}「${name}」（${typeLabel}）。`);
      if (typeLabel === "skill" || /\.md$/i.test(file.name)) skillChanged = true;
    }
  }
  notifyRegistryChanged(skillChanged);
  return `${lines.join("\n")}\n\n已同步到「能力库」，可直接查看或启用。`;
}