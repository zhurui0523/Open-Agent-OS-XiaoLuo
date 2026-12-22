import { eq, ne, and } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { packages } from "../../../../../db/schema";
import { requireEcosystemActor } from "../../../../lib/ecosystem-auth";
import { listDeveloperKeys } from "../../../../lib/developer-auth";
import { hybridSummary, listHybridEndpoints } from "../../../../lib/hybrid-runtime";
import { marketplaceAnalytics } from "../../../../lib/marketplace-ecosystem";
import {
  PROTOCOLS,
  PUBLIC_PROTOCOL_VERSION,
} from "../../../../lib/protocol-catalog";

const TEMPLATES = [
  {
    id: "skill",
    name: "Skill 模板",
    command: "agentos init skill dev.skill.example",
    description: "声明式专业方法，默认无代码执行权。",
  },
  {
    id: "agent",
    name: "Agent 模板",
    command: "agentos init agent dev.agent.example",
    description: "职责、指令、能力绑定和验收。",
  },
  {
    id: "plugin",
    name: "Plugin 模板",
    command: "agentos init plugin dev.plugin.example",
    description: "Tool 节点、远程运行时和最小权限。",
  },
  {
    id: "app",
    name: "App 模板",
    command: "agentos init app dev.app.example",
    description: "AppAPI、数据命名空间和事件。",
  },
  {
    id: "workflow",
    name: "Workflow 模板",
    command: "agentos init workflow dev.workflow.example",
    description: "步骤、重试、检查点和门禁。",
  },
];

export async function GET(request: Request) {
  try {
    const workspaceIdParam =
      new URL(request.url).searchParams.get("workspaceId") ?? undefined;
    const actor = await requireEcosystemActor(request, {
      scope: "protocol:read",
      access: "manage",
      workspaceId: workspaceIdParam,
    });
    const user = actor.user;
    const workspaceId = actor.workspaceId;
    const db = await getDb();
    const [packageRows, keys, market, hybrid, hybridEndpoints] =
      await Promise.all([
        db
          .select()
          .from(packages)
          .where(
            and(
              eq(packages.workspaceId, workspaceId),
              ne(packages.lifecycleState, "uninstalled"),
            ),
          ),
        listDeveloperKeys({ userId: user.id, workspaceId }),
        marketplaceAnalytics(),
        hybridSummary(),
        listHybridEndpoints(),
      ]);
    const byType = packageRows.reduce<Record<string, number>>((acc, row) => {
      acc[row.packageType] = (acc[row.packageType] ?? 0) + 1;
      return acc;
    }, {});
    const baseUrl = new URL(request.url).origin;
    return Response.json({
      workspaceId,
      user: {
        id: user.id,
        displayName: user.displayName,
        username: user.username,
      },
      protocolVersion: PUBLIC_PROTOCOL_VERSION,
      protocolCount: PROTOCOLS.length,
      protocols: PROTOCOLS.map((protocol) => ({
        slug: protocol.slug,
        name: protocol.name,
        version: protocol.version,
        status: protocol.status,
        description: protocol.description,
        compatibility: protocol.compatibility,
      })),
      apiKeys: keys,
      components: {
        total: packageRows.length,
        enabled: packageRows.filter((row) => row.enabled).length,
        byType,
      },
      marketplace: market,
      hybrid: { ...hybrid, endpoints: hybridEndpoints },
      templates: TEMPLATES,
      endpoints: {
        protocols: `${baseUrl}/api/v2/protocols`,
        validate: `${baseUrl}/api/v2/protocols/validate`,
        migrate: `${baseUrl}/api/v2/compat/migrate`,
        developerValidate: `${baseUrl}/api/v2/developer/validate`,
        developerPublish: `${baseUrl}/api/v2/developer/publish`,
        marketplace: `${baseUrl}/api/v2/marketplace`,
        hybrid: `${baseUrl}/api/v2/hybrid/invoke`,
      },
      docs: [
        {
          title: "快速开始",
          body: "agentos init skill dev.skill.example → agentos test → agentos pack → agentos publish",
        },
        {
          title: "鉴权",
          body: "在开发者中心创建 API Key，然后设置 AGENTOS_API_KEY。CLI 使用 Bearer 认证。",
        },
        {
          title: "兼容",
          body: "旧 Manifest 无需改库即可运行；发布和测试会先迁移到 Package 2.0。",
        },
      ],
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取开发者概览失败" },
      { status: 500 },
    );
  }
}
