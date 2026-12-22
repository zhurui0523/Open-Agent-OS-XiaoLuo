import fs from "node:fs/promises";
import path from "node:path";
import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { appBridgeDataRoot } from "../../../../lib/app-bridge";

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const ALLOWED_FILES = new Set(["model.FCStd", "model.stl", "model.step", "model.obj"]);

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const name = new URL(request.url).searchParams.get("name") ?? "";
    if (!SAFE_SEGMENT.test(workspaceId) || !ALLOWED_FILES.has(name)) {
      return Response.json({ error: "非法模型文件" }, { status: 400 });
    }
    const root = path.join(
      appBridgeDataRoot(),
      "sessions",
      `cadstudio-${workspaceId}`,
      "freecad",
    );
    const filePath = path.join(root, name);
    const content = await fs.readFile(filePath);
    const types: Record<string, string> = {
      ".stl": "model/stl",
      ".step": "application/step",
      ".obj": "text/plain; charset=utf-8",
      ".fcstd": "application/octet-stream",
    };
    return new Response(content, {
      headers: {
        "content-type": types[path.extname(name).toLowerCase()] ?? "application/octet-stream",
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "模型文件读取失败" },
      { status: 404 },
    );
  }
}
