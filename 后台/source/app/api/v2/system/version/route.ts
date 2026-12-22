import {
  readBuildInfo,
  readUpdateStatus,
  updateFeedConfig,
} from "../../../../lib/app-update";

// 版本号属于非敏感运行信息，供前端显示与独立更新器重启后校验版本使用。
export async function GET() {
  try {
    const current = readBuildInfo();
    const feed = updateFeedConfig();
    return Response.json({
      ok: true,
      current,
      updateEnabled: Boolean(feed.feedUrl),
      updateStatus: readUpdateStatus(),
      time: new Date().toISOString(),
    });
  } catch (error) {
    return Response.json(
      { ok: false, error: "读取系统版本失败" },
      { status: 500 },
    );
  }
}