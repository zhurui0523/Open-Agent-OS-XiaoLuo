import { and, eq } from "drizzle-orm";
import { getDb } from "../../db";
import {
  packageCapabilities,
  packages,
  packageVersions,
  registryEvents,
} from "../../db/schema";
import { canonicalPackageManifest, packageManifestSha256 } from "./package-trust";
import { parsePackagePayload } from "./package-contract";
import { mysqlNow } from "./mysql";
import { parseRebuildCanvasTemplate } from "./rebuild-canvas-template";

export function rebuildSkillPackageId(canvasId: string) {
  return `rebuild.skill.${canvasId.replace(/[^a-z0-9]/gi, "").slice(0, 8)}`;
}

export function rebuildStepCapabilityKey(packageId: string, templateNodeId: string) {
  return `${packageId}.step.${templateNodeId}`;
}

export async function ensureRebuildStepCapabilities(input: {
  packageId: string;
  packageName: string;
  templateYaml: string;
}): Promise<Record<string, string>> {
  const skillNodes = parseRebuildCanvasTemplate(input.templateYaml).nodes.filter(
    (node) => node.capability.startsWith("skill."),
  );
  if (!skillNodes.length) return {};
  const db = await getDb();
  const [base] = await db
    .select()
    .from(packageCapabilities)
    .where(
      and(
        eq(packageCapabilities.packageId, input.packageId),
        eq(packageCapabilities.capabilityKey, `${input.packageId}.run`),
      ),
    )
    .limit(1);
  if (!base) {
    throw new Error("Skill 包缺少整包能力，无法生成子步骤能力");
  }
  let baseSchema: Record<string, unknown> = {};
  try {
    baseSchema = JSON.parse(base.inputSchemaJson) as Record<string, unknown>;
  } catch {
    baseSchema = {};
  }
  const ids: Record<string, string> = {};
  for (const node of skillNodes) {
    const capabilityKey = rebuildStepCapabilityKey(input.packageId, node.id);
    const [existing] = await db
      .select({ id: packageCapabilities.id })
      .from(packageCapabilities)
      .where(
        and(
          eq(packageCapabilities.packageId, input.packageId),
          eq(packageCapabilities.capabilityKey, capabilityKey),
        ),
      )
      .limit(1);
    if (existing) {
      ids[node.id] = existing.id;
      continue;
    }
    const instructions = [
      `你是「${input.packageName}」Skill 包中的单步骤执行器。`,
      `本次只执行 ${node.id}（${node.capability}）这一步，不要重跑整包流程，也不要代替其他步骤。`,
      `本步骤输入：${node.inputs.join("、") || "无"}。`,
      `本步骤输出：${node.outputs.join("、") || "无"}。`,
      "只返回本步骤输出；上游引用必须保留，依赖缺失时返回 needs_input 或 blocked，不虚构资源或空产物。",
    ].join("\n");
    const stepId = crypto.randomUUID();
    await db.insert(packageCapabilities).values({
      id: stepId,
      capabilityKey,
      packageId: input.packageId,
      title: `${node.id} · ${node.capability}`.slice(0, 180),
      description: `「${input.packageName}」的子步骤能力：${node.id} / ${node.capability}`,
      modality: base.modality,
      contributionType: base.contributionType,
      inputSchemaJson: JSON.stringify({
        ...baseSchema,
        "x-xiaoluo-instructions": instructions,
      }),
      outputSchemaJson: base.outputSchemaJson,
      uiSchemaJson: base.uiSchemaJson,
      portsJson: base.portsJson,
      modelRequirementsJson: base.modelRequirementsJson,
      executionMode: base.executionMode,
      enabled: true,
    });
    ids[node.id] = stepId;
  }
  return ids;
}

export function buildRebuildSkillManifest(input: {
  canvasId: string;
  name: string;
  description: string;
  instructions: string;
}) {
  const id = rebuildSkillPackageId(input.canvasId);
  const capabilityKey = `${id}.run`;
  const instructions = input.instructions.trim().slice(0, 20_000);
  return parsePackagePayload({
    schemaVersion: "2.0",
    id,
    name: input.name.trim().slice(0, 120) || "七站重建 Skill",
    version: "1.0.0",
    description: input.description.trim().slice(0, 500),
    type: "skill",
    access: { scope: "personal" },
    runtime: { type: "declarative" },
    permissions: [],
    contributes: {
      skills: [
        {
          id: capabilityKey,
          title: input.name.trim().slice(0, 120) || "七站重建 Skill",
          description: input.description.trim().slice(0, 500),
          modality: "text",
          inputSchema: {
            type: "object",
            properties: {
              task: { type: "string", title: "任务" },
              context: { type: "string", title: "上下文" },
            },
            required: ["task"],
            "x-xiaoluo-instructions": instructions,
          },
          outputSchema: {
            type: "object",
            properties: {
              result: { type: "string" },
              evidence: { type: "array", items: { type: "string" } },
            },
          },
          executionMode: "model",
          modelRequirements: { required: true },
        },
      ],
    },
  });
}

export async function installRebuildSkill(input: {
  workspaceId: string;
  userId: string;
  canvasId: string;
  canvasTitle: string;
  description?: string;
  instructions: string;
  templateYaml?: string;
}) {
  const name = `${input.canvasTitle.trim().slice(0, 60) || "七站重建"} · Skill`;
  const description =
    input.description?.trim() ||
    `由七站重建流水线第⑦站自动生成的 Skill 包：${name}`;
  const manifest = buildRebuildSkillManifest({
    canvasId: input.canvasId,
    name,
    description,
    instructions: input.instructions,
  });
  const capability = manifest.contributes?.skills?.[0];
  if (!capability) throw new Error("Skill Manifest 缺少能力项");
  const db = await getDb();
  const existing = await db
    .select({ id: packages.id })
    .from(packages)
    .where(eq(packages.id, manifest.id))
    .limit(1);
  if (existing.length) {
    const steps = input.templateYaml
      ? await ensureRebuildStepCapabilities({
          packageId: manifest.id,
          packageName: name,
          templateYaml: input.templateYaml,
        })
      : {};
    return {
      packageId: manifest.id,
      capabilityKey: capability.id,
      name,
      installed: false,
      alreadyInstalled: true,
      stepCapabilities: Object.keys(steps).length,
    };
  }

  const manifestJson = canonicalPackageManifest(manifest);
  const integritySha256 = packageManifestSha256(manifestJson);
  const capabilityId = crypto.randomUUID();
  const now = mysqlNow();
  await db.insert(packages).values({
    id: manifest.id,
    packageKey: manifest.id,
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    name,
    version: manifest.version,
    description,
    packageType: "skill",
    runtimeType: "declarative",
    runtimeUrl: null,
    manifestJson,
    permissionsJson: "[]",
    lifecycleState: "active",
    healthStatus: "healthy",
    integritySha256,
    trustState: "reviewed",
    enabled: true,
    installedAt: now,
    updatedAt: now,
  });
  await db.insert(packageCapabilities).values({
    id: capabilityId,
    capabilityKey: capability.id,
    packageId: manifest.id,
    title: capability.title,
    description: capability.description ?? "",
    modality: "text",
    contributionType: "skill",
    inputSchemaJson: JSON.stringify(capability.inputSchema ?? {}),
    outputSchemaJson: JSON.stringify(capability.outputSchema ?? {}),
    uiSchemaJson: JSON.stringify(capability.uiSchema ?? {}),
    portsJson: JSON.stringify(capability.ports ?? []),
    modelRequirementsJson: JSON.stringify(
      capability.modelRequirements ?? { required: true },
    ),
    executionMode: "model",
    enabled: true,
  });
  await db.insert(packageVersions).values({
    id: crypto.randomUUID(),
    packageId: manifest.id,
    version: manifest.version,
    manifestJson,
    permissionsJson: "[]",
    integritySha256,
    installedBy: input.userId,
    installedAt: now,
  });
  const steps = input.templateYaml
    ? await ensureRebuildStepCapabilities({
        packageId: manifest.id,
        packageName: name,
        templateYaml: input.templateYaml,
      })
    : {};
  await db.insert(registryEvents).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    eventType: "rebuild.skill.installed",
    entityId: manifest.id,
    detailJson: JSON.stringify({
      canvasId: input.canvasId,
      capabilityKey: capability.id,
      name,
      stepCapabilities: Object.keys(steps).length,
    }),
  });
  return {
    packageId: manifest.id,
    capabilityKey: capability.id,
    name,
    installed: true,
    alreadyInstalled: false,
    stepCapabilities: Object.keys(steps).length,
  };
}
