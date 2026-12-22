import { requireUser, jsonError } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import {
  deleteWishPreference,
  listWishPreferences,
  recordWishPreferencesFromText,
} from "../../../../lib/wish-preferences";

async function resolveWorkspace(request: Request, userId: string, workspaceId: string) {
  const trimmed = workspaceId.trim();
  if (!trimmed) return null;
  await requireWorkspaceAccess(userId, trimmed, "view");
  return trimmed;
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const workspaceId = await resolveWorkspace(
      request,
      user.id,
      url.searchParams.get("workspaceId") ?? "",
    );
    if (!workspaceId) return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    const preferences = await listWishPreferences(workspaceId, user.id);
    return Response.json({ preferences });
  } catch (error) {
    return jsonError(error, "读取历史偏好失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as {
      workspaceId?: string;
      text?: string;
    };
    const workspaceId = await resolveWorkspace(request, user.id, body.workspaceId ?? "");
    if (!workspaceId) return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    const text = (body.text ?? "").trim();
    if (!text) return Response.json({ error: "请输入偏好内容" }, { status: 400 });
    const recorded = await recordWishPreferencesFromText({
      workspaceId,
      userId: user.id,
      text,
    });
    if (!recorded.length) {
      return Response.json(
        { error: "没有识别到可记住的偏好，请明确写出类别和值，例如「以后风格要克制」「默认禁用词：最便宜」" },
        { status: 400 },
      );
    }
    const preferences = await listWishPreferences(workspaceId, user.id);
    return Response.json({ ok: true, recorded, preferences });
  } catch (error) {
    return jsonError(error, "保存历史偏好失败");
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const workspaceId = await resolveWorkspace(
      request,
      user.id,
      url.searchParams.get("workspaceId") ?? "",
    );
    if (!workspaceId) return Response.json({ error: "workspaceId 必填" }, { status: 400 });
    const id = (url.searchParams.get("id") ?? "").trim();
    if (!id) return Response.json({ error: "偏好 id 必填" }, { status: 400 });
    const ok = await deleteWishPreference(workspaceId, user.id, id);
    if (!ok) return Response.json({ error: "删除失败" }, { status: 500 });
    const preferences = await listWishPreferences(workspaceId, user.id);
    return Response.json({ ok: true, preferences });
  } catch (error) {
    return jsonError(error, "删除历史偏好失败");
  }
}