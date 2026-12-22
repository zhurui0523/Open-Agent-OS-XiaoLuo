/**
 * GET /api/v2/apps/adapters
 * 列出内置与用户安装的软件适配器（只读）。
 */
import { jsonError, requireUser } from "../../../../lib/auth";
import { listAppAdapters, type AppAdapterSummary } from "../../../../lib/app-bridge";

export async function GET(request: Request) {
  try {
    await requireUser(request);
    const adapters = await listAppAdapters();
    // 不把适配器在服务端的绝对目录暴露给前端
    const publicAdapters = adapters.map((adapter) => {
      const { directory: _directory, ...rest } = adapter as AppAdapterSummary & {
        directory?: string;
      };
      return rest;
    });
    return Response.json({ adapters: publicAdapters });
  } catch (error) {
    return jsonError(error, "读取软件适配器失败");
  }
}
