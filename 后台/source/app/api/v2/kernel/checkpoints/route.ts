import { requireUser } from "../../../../lib/auth";
import { readKernelRun } from "../../../../lib/kernel-worker";

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const runId = new URL(request.url).searchParams.get("runId")?.trim();
    if (!runId) {
      return Response.json({ error: "runId 必填" }, { status: 400 });
    }
    const snapshot = await readKernelRun(runId, user.id);
    const graph = parseJson<{ nodes?: unknown[]; edges?: unknown[] }>(
      snapshot.run.graphJson,
      { nodes: [], edges: [] },
    );
    const tasks = snapshot.tasks.map((task) => ({
      nodeId: task.nodeId,
      status: task.status,
      attempt: task.attempt,
      maxAttempts: task.maxAttempts,
      executor: task.executor,
      error: task.error,
      output: parseJson<unknown>(task.outputJson, null),
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      updatedAt: task.updatedAt,
    }));
    const succeeded = tasks.filter((task) => task.status === "succeeded");
    const failed = tasks.filter((task) => task.status === "failed");
    const pending = tasks.filter((task) =>
      ["queued", "running", "waiting", "paused"].includes(task.status),
    );
    return Response.json({
      runId,
      status: snapshot.run.status,
      desiredStatus: snapshot.run.desiredStatus,
      graph,
      checkpoint: {
        resumeToken: btoa(runId),
        completedNodeIds: succeeded.map((task) => task.nodeId),
        failedNodeIds: failed.map((task) => task.nodeId),
        pendingNodeIds: pending.map((task) => task.nodeId),
        eventCursor:
          snapshot.events.length > 0
            ? snapshot.events[snapshot.events.length - 1].id
            : null,
        canResume: succeeded.length > 0 || failed.length > 0,
        canReplayCompleted: succeeded.length > 0,
      },
      tasks,
      events: snapshot.events,
      canvasRevision: snapshot.canvasRevision,
      canvasPersistenceError: snapshot.canvasPersistenceError,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "检查点读取失败",
      },
      { status: 500 },
    );
  }
}
