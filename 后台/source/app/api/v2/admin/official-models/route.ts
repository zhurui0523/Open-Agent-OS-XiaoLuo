import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { modelConnections, registryEvents } from "../../../../../db/schema";
import type { ModelConnectionDraft } from "../../../../types";
import { requireSystemAdmin } from "../../../../lib/auth";
import type { AuthUser } from "../../../../lib/auth";
import { mysqlNow } from "../../../../lib/mysql";
import { serializeModel } from "../../../../lib/registry-serialization";
import {
  deleteModelSecretIfUnreferenced,
  saveSecret,
} from "../../../../lib/secret-vault";
import { validateModelDraft } from "../../../../lib/model-draft-validation";
import { MODEL_ACCESS_SCOPE_KEY } from "../../../../lib/registry-access";
import {
  ensureOfficialModelWorkspace,
  isOfficialModelUiJson,
  OFFICIAL_MODEL_UI_KEY,
  OFFICIAL_MODEL_WORKSPACE_ID,
} from "../../../../lib/official-models";

function adminContext(user: AuthUser) {
  return { userId: user.id, platformRole: user.platformRole, canManage: true };
}

function officialUiSchema(uiSchema: Record<string, unknown> | undefined) {
  return {
    ...(uiSchema ?? {}),
    // 官方模型对所有人可见：访问范围记为 workspace，并打上官方标记
    [MODEL_ACCESS_SCOPE_KEY]: "workspace",
    [OFFICIAL_MODEL_UI_KEY]: true,
  };
}

function errorResponse(error: unknown, status = 400) {
  if (error instanceof Error) {
    return Response.json({ error: error.message }, { status });
  }
  return Response.json({ error: "官方模型操作失败" }, { status });
}

export async function GET(request: Request) {
  try {
    const user = await requireSystemAdmin(request);
    const db = await getDb();
    const rows = await db
      .select()
      .from(modelConnections)
      .where(eq(modelConnections.workspaceId, OFFICIAL_MODEL_WORKSPACE_ID))
      .orderBy(asc(modelConnections.priority), asc(modelConnections.createdAt));
    return Response.json({
      models: rows
        .filter((row) => isOfficialModelUiJson(row.uiSchemaJson))
        .map((row) => serializeModel(row, adminContext(user))),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return errorResponse(error, 500);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireSystemAdmin(request);
    const payload = (await request.json()) as ModelConnectionDraft & {
      secretValue?: string;
      secretName?: string;
    };
    const draft = validateModelDraft(payload);
    await ensureOfficialModelWorkspace(user.id);
    const secretValue = payload.secretValue?.trim();
    const storedSecret = secretValue
      ? await saveSecret({
          workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
          userId: user.id,
          name: payload.secretName || `${draft.name} API Key`,
          value: secretValue,
          purpose: "model_api_key",
        })
      : null;
    if (!storedSecret && !draft.credentialRef) {
      throw new Error("请填写 API Key 后再保存官方模型");
    }
    const db = await getDb();
    const now = mysqlNow();
    const id = `model_${crypto.randomUUID()}`;
    await db.insert(modelConnections).values({
      id,
      workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      createdBy: user.id,
      name: draft.name,
      protocol: draft.protocol,
      baseUrl: draft.baseUrl,
      modelName: draft.modelName,
      modalitiesJson: JSON.stringify(draft.modalities),
      parameterSchemaJson: JSON.stringify(draft.parameterSchema ?? {}),
      uiSchemaJson: JSON.stringify(
        officialUiSchema(draft.uiSchema as Record<string, unknown>),
      ),
      inputConstraintsJson: JSON.stringify(draft.inputConstraints ?? {}),
      capabilityTagsJson: JSON.stringify(draft.capabilityTags ?? []),
      credentialRef: draft.credentialRef ?? null,
      secretRefId: storedSecret?.id ?? null,
      priority: draft.priority,
      fallbackModelId: null,
      maxConcurrency: draft.maxConcurrency,
      retryLimit: draft.retryLimit,
      circuitFailureThreshold: draft.circuitFailureThreshold,
      circuitCooldownSeconds: draft.circuitCooldownSeconds,
      state: "attention",
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    const [saved] = await db
      .select()
      .from(modelConnections)
      .where(eq(modelConnections.id, id))
      .limit(1);
    if (!saved) throw new Error("官方模型创建后无法读取");
    await db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      actorUserId: user.id,
      eventType: "model.official.created",
      entityId: id,
      detailJson: JSON.stringify({ protocol: draft.protocol }),
    });
    return Response.json(
      { model: serializeModel(saved, adminContext(user)) },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireSystemAdmin(request);
    const payload = (await request.json()) as Partial<ModelConnectionDraft> & {
      id?: string;
      enabled?: boolean;
      secretValue?: string;
      secretName?: string;
    };
    if (!payload.id) return errorResponse(new Error("id 必填"));
    const db = await getDb();
    const [existing] = await db
      .select()
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.id, payload.id),
          eq(modelConnections.workspaceId, OFFICIAL_MODEL_WORKSPACE_ID),
        ),
      )
      .limit(1);
    if (!existing) return errorResponse(new Error("官方模型不存在"), 404);

    let update: Partial<typeof modelConnections.$inferInsert>;
    if (typeof payload.enabled === "boolean" && !payload.name) {
      update = { enabled: payload.enabled, updatedAt: mysqlNow() };
    } else {
      const draft = validateModelDraft(payload);
      await ensureOfficialModelWorkspace(user.id);
      const secretValue = payload.secretValue?.trim();
      const storedSecret = secretValue
        ? await saveSecret({
            workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
            userId: user.id,
            name: payload.secretName || `${draft.name} API Key`,
            value: secretValue,
            purpose: "model_api_key",
          })
        : null;
      const nextSecretRefId = storedSecret?.id ?? existing.secretRefId;
      if (!nextSecretRefId && !draft.credentialRef) {
        throw new Error("请填写 API Key 后再保存官方模型");
      }
      update = {
        name: draft.name,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        modelName: draft.modelName,
        modalitiesJson: JSON.stringify(draft.modalities),
        parameterSchemaJson: JSON.stringify(draft.parameterSchema ?? {}),
        uiSchemaJson: JSON.stringify(
          officialUiSchema(draft.uiSchema as Record<string, unknown>),
        ),
        inputConstraintsJson: JSON.stringify(draft.inputConstraints ?? {}),
        capabilityTagsJson: JSON.stringify(draft.capabilityTags ?? []),
        credentialRef: draft.credentialRef ?? null,
        secretRefId: nextSecretRefId,
        priority: draft.priority,
        fallbackModelId: null,
        maxConcurrency: draft.maxConcurrency,
        retryLimit: draft.retryLimit,
        circuitFailureThreshold: draft.circuitFailureThreshold,
        circuitCooldownSeconds: draft.circuitCooldownSeconds,
        state: "attention",
        latencyMs: null,
        lastCheckedAt: null,
        updatedAt: mysqlNow(),
      };
    }
    await db
      .update(modelConnections)
      .set(update)
      .where(
        and(
          eq(modelConnections.id, payload.id),
          eq(modelConnections.workspaceId, OFFICIAL_MODEL_WORKSPACE_ID),
        ),
      );
    const [updated] = await db
      .select()
      .from(modelConnections)
      .where(eq(modelConnections.id, payload.id))
      .limit(1);
    if (!updated) return errorResponse(new Error("官方模型不存在"), 404);
    if (
      existing.secretRefId &&
      updated.secretRefId !== existing.secretRefId
    ) {
      await deleteModelSecretIfUnreferenced({
        secretRefId: existing.secretRefId,
        workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      });
    }
    await db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      actorUserId: user.id,
      eventType:
        typeof payload.enabled === "boolean" && !payload.name
          ? payload.enabled
            ? "model.official.enabled"
            : "model.official.disabled"
          : "model.official.updated",
      entityId: updated.id,
      detailJson: JSON.stringify({ protocol: updated.protocol }),
    });
    return Response.json({ model: serializeModel(updated, adminContext(user)) });
  } catch (error) {
    if (error instanceof Response) return error;
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireSystemAdmin(request);
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) return errorResponse(new Error("id 必填"));
    const db = await getDb();
    const [existing] = await db
      .select({
        id: modelConnections.id,
        secretRefId: modelConnections.secretRefId,
      })
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.id, id),
          eq(modelConnections.workspaceId, OFFICIAL_MODEL_WORKSPACE_ID),
        ),
      )
      .limit(1);
    if (!existing) return errorResponse(new Error("官方模型不存在"), 404);
    await db
      .delete(modelConnections)
      .where(
        and(
          eq(modelConnections.id, id),
          eq(modelConnections.workspaceId, OFFICIAL_MODEL_WORKSPACE_ID),
        ),
      );
    if (existing.secretRefId) {
      await deleteModelSecretIfUnreferenced({
        secretRefId: existing.secretRefId,
        workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      });
    }
    await db.insert(registryEvents).values({
      id: crypto.randomUUID(),
      workspaceId: OFFICIAL_MODEL_WORKSPACE_ID,
      actorUserId: user.id,
      eventType: "model.official.deleted",
      entityId: id,
      detailJson: "{}",
    });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Response) return error;
    return errorResponse(error, 500);
  }
}