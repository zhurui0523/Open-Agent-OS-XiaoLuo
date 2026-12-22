import { jsonError, requireUser } from "../../../../lib/auth";
import { dispatchKernelRun, readKernelRun } from "../../../../lib/kernel-worker";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as { runId?: string };
    if (!payload.runId) {
      return Response.json({ error: "runId 必填" }, { status: 400 });
    }
    const runId = payload.runId;
    // 不阻塞请求：run 可能跑几分钟，客户端每 1.5s 轮询状态即可，
    // 挂在这里会让「派发」变成「等整条工作流结束」。
    void dispatchKernelRun(runId, user.id).catch((error) => {
      console.error(
        `[kernel-dispatch] run ${runId} failed:`,
        error instanceof Error ? error.message : error,
      );
    });
    return Response.json(await readKernelRun(runId, user.id));
  } catch (error) {
    return jsonError(error, "运行队列调度失败");
  }
}
