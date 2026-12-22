import { and, eq, ne } from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  kernelRuns,
  kernelTasks,
  packages,
  registryEvents,
} from "../../../../../db/schema";
import { requireUser } from "../../../../lib/auth";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { packageAvailableToUser } from "../../../../lib/package-availability";
import { ensureOutboxConsumer, outboxSnapshot } from "../../../../lib/outbox-consumer";
import { supervisorSnapshot } from "../../../../lib/process-supervisor";

const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting", "paused"]);
const FAILED_TASK_STATUSES = new Set(["failed", "canceled"]);

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(
      request,
      user.id,
      "view",
    );
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    ensureOutboxConsumer();
    const db = await getDb();
    const [packageRows, runRows, taskRows, recentEvents, outbox] = await Promise.all([
      db
        .select()
        .from(packages)
        .where(
          and(
            packageAvailableToUser(workspaceId, user.id),
            ne(packages.lifecycleState, "uninstalled"),
          ),
        ),
      db
        .select({ status: kernelRuns.status, createdAt: kernelRuns.createdAt })
        .from(kernelRuns)
        .where(eq(kernelRuns.workspaceId, workspaceId)),
      db
        .select({ status: kernelTasks.status })
        .from(kernelTasks)
        .innerJoin(kernelRuns, eq(kernelRuns.id, kernelTasks.runId))
        .where(eq(kernelRuns.workspaceId, workspaceId)),
      db
        .select()
        .from(registryEvents)
        .where(eq(registryEvents.workspaceId, workspaceId))
        .orderBy(registryEvents.createdAt)
        .limit(30),
      outboxSnapshot(),
    ]);

    const runStatus = runRows.reduce<Record<string, number>>((acc, row) => {
      acc[row.status] = (acc[row.status] ?? 0) + 1;
      return acc;
    }, {});
    const activeRuns = runRows.filter((row) =>
      ACTIVE_RUN_STATUSES.has(row.status),
    ).length;
    const failedTasks = taskRows.filter((row) =>
      FAILED_TASK_STATUSES.has(row.status),
    ).length;
    const disabledPackages = packageRows.filter((row) => !row.enabled).length;
    const unhealthyPackages = packageRows.filter((row) =>
      ["unavailable", "failed", "build_required"].includes(row.healthStatus),
    ).length;
    const maxConcurrentRuns = Math.max(
      1,
      Number(process.env.KERNEL_MAX_CONCURRENT_RUNS ?? 4) || 4,
    );
    const maxPackages = Math.max(
      20,
      Number(process.env.KERNEL_MAX_PACKAGES ?? 200) || 200,
    );

    return Response.json({
      status:
        unhealthyPackages > 0 || failedTasks > 0 ? "degraded" : "healthy",
      workspaceId,
      components: {
        total: packageRows.length,
        enabled: packageRows.filter((row) => row.enabled).length,
        disabled: disabledPackages,
        unhealthy: unhealthyPackages,
        processes: packageRows.map((row) => ({
          id: row.id,
          name: row.name,
          kind: row.packageType,
          runtimeType: row.runtimeType,
          lifecycle: row.lifecycleState,
          enabled: row.enabled,
          health: row.healthStatus,
          trust: row.trustState,
          updatedAt: row.updatedAt,
        })),
      },
      runs: {
        total: runRows.length,
        active: activeRuns,
        byStatus: runStatus,
        failedTasks,
      },
      resources: {
        concurrency: {
          used: activeRuns,
          limit: maxConcurrentRuns,
          available: Math.max(0, maxConcurrentRuns - activeRuns),
        },
        packages: {
          used: packageRows.length,
          limit: maxPackages,
          available: Math.max(0, maxPackages - packageRows.length),
        },
      },
      supervisor: supervisorSnapshot(workspaceId),
      outbox,
      events: {
        recent: recentEvents.slice(-10),
        count: recentEvents.length,
      },
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Kernel 健康检查失败",
      },
      { status: 500 },
    );
  }
}
