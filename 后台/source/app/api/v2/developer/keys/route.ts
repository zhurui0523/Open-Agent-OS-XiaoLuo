import { requireUser } from "../../../../lib/auth";
import {
  createDeveloperKey,
  listDeveloperKeys,
  revokeDeveloperKey,
} from "../../../../lib/developer-auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
    );
    return Response.json({
      workspaceId,
      keys: await listDeveloperKeys({ userId: user.id, workspaceId }),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "读取 API Key 失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json()) as {
      workspaceId?: string;
      name?: string;
      scopes?: unknown;
      expiresDays?: number;
    };
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
      body,
    );
    const result = await createDeveloperKey({
      user,
      workspaceId,
      name: body.name,
      scopes: body.scopes,
      expiresDays: Number(body.expiresDays ?? 90),
    });
    return Response.json({ workspaceId, ...result }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "创建 API Key 失败" },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "manage",
    );
    const keyId = new URL(request.url).searchParams.get("keyId") ?? "";
    if (!keyId) {
      return Response.json({ error: "缺少 keyId" }, { status: 400 });
    }
    const key = await revokeDeveloperKey({
      userId: user.id,
      workspaceId,
      keyId,
    });
    if (!key) {
      return Response.json({ error: "API Key 不存在" }, { status: 404 });
    }
    return Response.json({ workspaceId, key });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "吊销 API Key 失败" },
      { status: 500 },
    );
  }
}
