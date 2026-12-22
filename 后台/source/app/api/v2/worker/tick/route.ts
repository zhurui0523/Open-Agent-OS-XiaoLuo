import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  or,
} from "drizzle-orm";
import { getDb } from "../../../../../db";
import {
  generationJobs,
  kernelRuns,
  systemHeartbeats,
} from "../../../../../db/schema";
import { dispatchKernelRun } from "../../../../lib/kernel-worker";
import { pollGenerationJob } from "../../../../lib/model-async-jobs";
import { mysqlNow } from "../../../../lib/mysql";
import { purgeExpiredTrashedAssets } from "../../../../lib/asset-trash-cleanup";
import { ensureOutboxConsumer } from "../../../../lib/outbox-consumer";

function authorizeWorker(request: Request) {
  const configured = process.env.RUNTIME_WORKER_TOKEN?.trim();
  const authorization = request.headers.get("authorization")?.trim();
  const bearer = authorization?.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";
  const provided =
    request.headers.get("x-runtime-worker-token")?.trim() || bearer;
  if (!configured || !provided || configured !== provided) {
    throw new Response("Unauthorized worker", { status: 401 });
  }
}

function workerInstanceId() {
  return (
    process.env.RUNTIME_SCHEDULER_NAME?.trim() ||
    process.env.HOSTNAME?.trim() ||
    "sites-scheduler"
  ).slice(0, 160);
}

// 多任务并行：同一进程内正在推进的 run（一次 tick 不再串行等待上一个 run 结束）。
// 租约仍然兜住跨进程重复派发，这里只是避免自己重复拉起同一 run。
const inFlightRuns = new Map<string, Promise<unknown>>();
const maxConcurrentRuns = Math.max(
  1,
  Number.parseInt(process.env.KERNEL_RUN_CONCURRENCY ?? "6", 10) || 6,
);

async function recordHeartbeat(
  status: "healthy" | "degraded",
  detail: Record<string, unknown>,
) {
  const db = await getDb();
  const now = mysqlNow();
  await db
    .insert(systemHeartbeats)
    .values({
      component: "runtime-scheduler",
      instanceId: workerInstanceId(),
      status,
      detailJson: JSON.stringify(detail),
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onDuplicateKeyUpdate({
      set: {
        instanceId: workerInstanceId(),
        status,
        detailJson: JSON.stringify(detail),
        lastSeenAt: now,
        updatedAt: now,
      },
    });
}

export async function POST(request: Request) {
  try {
    authorizeWorker(request);
    ensureOutboxConsumer();
    const db = await getDb();
    const now = mysqlNow();
    const trashCleanup = await purgeExpiredTrashedAssets({
      db,
      batchSize: 500,
    });
    const dueJobs = await db
      .select({
        id: generationJobs.id,
        workspaceId: generationJobs.workspaceId,
      })
      .from(generationJobs)
      .where(
        and(
          inArray(generationJobs.status, ["submitted", "running"]),
          lte(generationJobs.nextPollAt, now),
          or(
            isNull(generationJobs.leaseExpiresAt),
            lte(generationJobs.leaseExpiresAt, now),
          ),
        ),
      )
      .orderBy(asc(generationJobs.nextPollAt))
      .limit(20);
    const jobResults: Array<{
      id: string;
      status: string;
      error?: string;
    }> = [];
    const jobSettled = await Promise.allSettled(
      dueJobs.map(async (job) => {
        const result = await pollGenerationJob(job.id, job.workspaceId);
        return { id: job.id, status: result.status };
      }),
    );
    jobSettled.forEach((item, index) => {
      if (item.status === "fulfilled") {
        jobResults.push(item.value);
      } else {
        jobResults.push({
          id: dueJobs[index].id,
          status: "failed",
          error:
            item.reason instanceof Error
              ? item.reason.message
              : "异步任务查询失败",
        });
      }
    });

    const runnable = await db
      .select({
        id: kernelRuns.id,
        createdBy: kernelRuns.createdBy,
      })
      .from(kernelRuns)
      .where(
        and(
          eq(kernelRuns.desiredStatus, "running"),
          or(
            eq(kernelRuns.status, "queued"),
            and(
              eq(kernelRuns.status, "running"),
              or(
                isNull(kernelRuns.leaseExpiresAt),
                lte(kernelRuns.leaseExpiresAt, now),
              ),
            ),
          ),
        ),
      )
      .orderBy(asc(kernelRuns.updatedAt))
      .limit(8);
    const runResults: Array<{
      id: string;
      status: string;
      error?: string;
    }> = [];
    for (const run of runnable) {
      // 已在推进的 run 不重复拉起；并发上限用 KERNEL_RUN_CONCURRENCY 调
      if (inFlightRuns.has(run.id)) {
        runResults.push({ id: run.id, status: "in_flight" });
        continue;
      }
      if (inFlightRuns.size >= maxConcurrentRuns) {
        runResults.push({ id: run.id, status: "deferred" });
        continue;
      }
      // 并行派发，不在 tick 里等整条工作流跑完：长任务几分钟，
      // 串行会让第二个 run 一直排队等第一个结束
      const pending = dispatchKernelRun(run.id, run.createdBy)
        .then((result) => result.run.status)
        .catch((error) => {
          console.error(
            `[inproc-scheduler] run ${run.id} dispatch failed:`,
            error instanceof Error ? error.message : error,
          );
          return "failed";
        })
        .finally(() => {
          inFlightRuns.delete(run.id);
        });
      inFlightRuns.set(run.id, pending);
      runResults.push({ id: run.id, status: "dispatched" });
    }
    await recordHeartbeat("healthy", {
      checkedAt: new Date().toISOString(),
      generationJobs: jobResults.length,
      kernelRuns: runResults.length,
      expiredTrashAssets: trashCleanup.deletedAssets,
      expiredTrashObjects: trashCleanup.deletedObjects,
      failed:
        jobResults.filter((item) => item.status === "failed").length +
        runResults.filter((item) => item.status === "failed").length,
    });
    return Response.json({
      ok: true,
      checkedAt: new Date().toISOString(),
      jobs: jobResults,
      runs: runResults,
      trashCleanup,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    const cause =
      error instanceof Error
        ? (error as Error & { cause?: unknown }).cause
        : undefined;
    const causeMessage =
      cause instanceof Error
        ? cause.message
        : cause && typeof cause === "object" && "message" in cause
          ? String((cause as { message?: unknown }).message ?? "")
          : "";
    await recordHeartbeat("degraded", {
      checkedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message.slice(0, 500) : "unknown",
      ...(causeMessage ? { cause: causeMessage.slice(0, 500) } : {}),
    }).catch(() => undefined);
    return Response.json(
      {
        error: error instanceof Error ? error.message : "Worker tick failed",
        ...(process.env.NODE_ENV !== "production" && causeMessage
          ? { cause: causeMessage }
          : {}),
      },
      { status: 500 },
    );
  }
}
