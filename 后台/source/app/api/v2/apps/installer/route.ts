/**
 * POST /api/v2/apps/installer  启动 sidecar 安装任务
 * GET  /api/v2/apps/installer?jobId=...  查询进度
 * GET  /api/v2/apps/installer?appId=freecad  查询是否已安装
 *
 * 安装会向本机写入软件目录，只允许系统管理员触发。
 */
import { jsonError, requireUser } from "../../../../lib/auth";
import {
  getAppInstallJob,
  getInstalledApp,
  startAppInstall,
} from "../../../../lib/app-installer";
import {
  enforceRateLimit,
  privateRateLimitSubject,
} from "../../../../lib/rate-limit";

function requireSystemAdmin(user: { platformRole?: string }) {
  if (user.platformRole !== "system_admin") {
    throw Response.json({ error: "只有系统管理员可以安装本机软件" }, { status: 403 });
  }
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    requireSystemAdmin(user);
    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId");
    if (jobId) return Response.json({ job: await getAppInstallJob(jobId) });
    const appId = url.searchParams.get("appId") || "freecad";
    return Response.json({
      appId,
      installed: await getInstalledApp(appId),
    });
  } catch (error) {
    return jsonError(error, "读取安装状态失败");
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    requireSystemAdmin(user);
    await enforceRateLimit({
      subject: await privateRateLimitSubject(user.id),
      route: "app.installer",
      max: 3,
      windowMs: 10 * 60_000,
    });
    const payload = (await request.json().catch(() => ({}))) as { appId?: string };
    const appId = String(payload.appId || "freecad").trim();
    return Response.json({ job: await startAppInstall({ appId, userId: user.id }) }, { status: 202 });
  } catch (error) {
    return jsonError(error, "启动安装失败");
  }
}
