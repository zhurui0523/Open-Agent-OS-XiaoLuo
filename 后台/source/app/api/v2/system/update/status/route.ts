import {
  readBuildInfo,
  readUpdateStatus,
  updatePaths,
} from "../../../../../lib/app-update";
import { jsonError, requireUser } from "../../../../../lib/auth";
import { existsSync } from "node:fs";

export async function GET(request: Request) {
  try {
    await requireUser(request);
    const paths = updatePaths();
    return Response.json({
      ok: true,
      current: readBuildInfo(),
      status: readUpdateStatus(),
      lock: existsSync(paths.lock),
      time: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error, "读取更新状态失败");
  }
}