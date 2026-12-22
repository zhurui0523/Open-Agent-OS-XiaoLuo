/**
 * 协作板实时订阅推送（SSE）：GET /api/v2/brain/collab/stream?conversationId=...
 *
 * 连接时先推一次当前落盘快照，之后每产生新的协作板写操作（派发/回填/留言/交接/升级）
 * 由 FileCollabStore.save 触发同进程 pubsub 实时推送；15s 心跳保活。
 */
import { requireUser, jsonError } from "../../../../../lib/auth";
import { FileCollabStore, getLatestCollabBoard, subscribeCollabBoard } from "../../../../../lib/brain-collab-store";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const conversationId = (url.searchParams.get("conversationId") ?? "").trim();
    if (!conversationId) {
      return Response.json({ error: "conversationId 必填" }, { status: 400 });
    }
    const encoder = new TextEncoder();
    const store = new FileCollabStore(user.id, conversationId);
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        const send = (event: string, payload: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
          } catch {
            cleanup();
          }
        };
        const pushSnapshot = (snapshot: unknown) => {
          send("snapshot", { conversationId, snapshot, pushedAt: new Date().toISOString() });
        };
        const initial = getLatestCollabBoard(user.id, conversationId) ?? store.load();
        pushSnapshot(initial);
        const unsubscribe = subscribeCollabBoard(user.id, conversationId, (snapshot) => pushSnapshot(snapshot));
        heartbeat = setInterval(() => send("ping", { at: new Date().toISOString() }), 15_000);
        cleanup = () => {
          if (closed) return;
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // 客户端已断开
          }
        };
        request.signal.addEventListener("abort", cleanup);
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  } catch (error) {
    return jsonError(error, "订阅协作板失败");
  }
}
