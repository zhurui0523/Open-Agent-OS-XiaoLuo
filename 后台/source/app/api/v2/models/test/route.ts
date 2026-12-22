import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  modelCatalogEntries,
  modelConnections,
  registryEvents,
} from "../../../../../db/schema";
import { probeModelAdapter } from "../../../../lib/model-adapters";
import { serializeModel } from "../../../../lib/registry-serialization";
import type { ModelProtocol, NodeKind } from "../../../../types";
import { mysqlNow } from "../../../../lib/mysql";
import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { resolveSecret } from "../../../../lib/secret-vault";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import {
  canManageRegistryResource,
  modelAccessScope,
} from "../../../../lib/registry-access";
import { OFFICIAL_MODEL_WORKSPACE_ID } from "../../../../lib/official-models";

function parsedUiSchema(uiSchemaJson: string) {
  try {
    return JSON.parse(uiSchemaJson) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      id?: string;
      workspaceId?: string;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
      payload,
    );
    if (!payload.id) {
      return Response.json({ error: "id 必填" }, { status: 400 });
    }
    await enforceRateLimit({
      subject: user.id,
      route: `models:test:${payload.id}`,
      max: 10,
      windowMs: 60_000,
    });
    const db = await getDb();
    const [row] = await db
      .select()
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.id, payload.id),
          inArray(modelConnections.workspaceId, [
            workspaceId,
            OFFICIAL_MODEL_WORKSPACE_ID,
          ]),
        ),
      )
      .limit(1);
    if (!row) return Response.json({ error: "模型连接不存在" }, { status: 404 });
    // 官方模型存放在保留工作区，测试后的状态 / 事件也应记回它自己的工作区
    const modelWorkspaceId = row.workspaceId;

    if (
      !canManageRegistryResource({
        scope: modelAccessScope(parsedUiSchema(row.uiSchemaJson)),
        createdBy: row.createdBy,
        userId: user.id,
        platformRole: user.platformRole,
        canManageWorkspace: true,
      })
    ) {
      return Response.json(
        { error: "无权测试其他用户的个人模型连接" },
        { status: 403 },
      );
    }

    let modalities: NodeKind[] = [];
    try {
      modalities = JSON.parse(row.modalitiesJson) as NodeKind[];
    } catch {
      modalities = [];
    }
    const credential = row.secretRefId
      ? await resolveSecret(row.secretRefId, modelWorkspaceId)
      : row.credentialRef
        ? process.env[row.credentialRef]
        : undefined;
    const result = await probeModelAdapter({
      protocol: row.protocol as ModelProtocol,
      baseUrl: row.baseUrl,
      modelName: row.modelName,
      modalities,
      credential,
    });
    const checkedAt = mysqlNow();
    if (result.ok && result.catalog) {
      await db
        .update(modelCatalogEntries)
        .set({ available: false })
        .where(eq(modelCatalogEntries.connectionId, row.id));
      for (const model of result.catalog) {
        await db
          .insert(modelCatalogEntries)
          .values({
            id: `catalog_${crypto.randomUUID()}`,
            workspaceId: modelWorkspaceId,
            connectionId: row.id,
            modelId: model.id,
            displayName: model.displayName,
            modalitiesJson: JSON.stringify(model.modalities),
            available: true,
            metadataJson: JSON.stringify(model.metadata),
            discoveredAt: checkedAt,
            lastSeenAt: checkedAt,
          })
          .onDuplicateKeyUpdate({
            set: {
              displayName: model.displayName,
              modalitiesJson: JSON.stringify(model.modalities),
              available: true,
              metadataJson: JSON.stringify(model.metadata),
              lastSeenAt: checkedAt,
            },
          });
      }
    }
    await db
      .update(modelConnections)
      .set({
        state: result.state,
        latencyMs: result.latencyMs,
        lastCheckedAt: checkedAt,
        ...(result.ok
          ? {
              catalogSyncedAt: checkedAt,
              circuitState: "closed",
              circuitFailureCount: 0,
              circuitOpenedAt: null,
            }
          : {}),
        updatedAt: checkedAt,
      })
      .where(eq(modelConnections.id, row.id));
    const [updated] = await db
      .select()
      .from(modelConnections)
      .where(eq(modelConnections.id, row.id))
      .limit(1);
    if (!updated) {
      return Response.json({ error: "模型连接不存在" }, { status: 404 });
    }
    await db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: modelWorkspaceId,
      actorUserId: user.id,
      eventType: result.ok ? "model.healthy" : "model.attention",
      entityId: row.id,
      detailJson: JSON.stringify({
        message: result.message,
        discoveredModels: result.catalog?.length ?? 0,
        latencyMs: result.latencyMs,
      }),
    });
    return Response.json({
      model: serializeModel(updated),
      probe: {
        ok: result.ok,
        state: result.state,
        latencyMs: result.latencyMs,
        message: result.message,
        discoveredModels: result.discoveredModels,
        catalogCount: result.catalog?.length ?? 0,
      },
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "连接测试失败" },
      { status: 500 },
    );
  }
}
