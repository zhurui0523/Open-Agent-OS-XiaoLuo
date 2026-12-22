import { and, eq, inArray } from "drizzle-orm";
import type { RowDataPacket } from "mysql2/promise";
import { getDb } from "../../db";
import {
  assetRelations,
  generationJobs,
  kernelRuns,
  kernelTasks,
  modelConnections,
  packageCapabilities,
  packages,
  runEvents,
} from "../../db/schema";
import type {
  CanvasEdge,
  CanvasNode,
  KernelNodeOutput,
  KernelUpstreamInput,
  WishSpec,
} from "../types";
import {
  executeBuiltin,
  executeIsolatedPackage,
  executeRemotePackage,
  type ExecutorResult,
  type KernelNodeRequest,
} from "./kernel-executors";
import { invokeRoutedModel } from "./model-runtime-router";
import { validateRuntimeModel } from "./runtime-capability";
import {
  getFileBucket,
  MAX_FILE_BYTES,
  storeAsset,
} from "./asset-kernel";
import { mysqlExecute, mysqlNow, mysqlRows } from "./mysql";
import { compileWorkflow } from "./workflow-kernel";
import { artifactFormat, artifactName } from "./artifact-format";
import { batchModeForNode, roleForNode } from "./node-role";
import { packageAvailableToUser } from "./package-availability";
import { sharedModelWorkspaceIds } from "./organization-workspaces";
import {
  canAccessRegistryResource,
  modelAccessScope,
} from "./registry-access";
import {
  fetchExternalEndpoint,
  readResponseBytesLimited,
} from "./model-adapters";
import { skillInstructionsFromSchema } from "./skill-markdown";
import { brainWorkspaceRoot } from "./brain-sandbox";
import {
  stageRebuildArtifacts,
  stagedBundleToExecutor,
} from "./rebuild-artifact-staging";
import {
  parseModelInputConstraints,
  validateModelInputAssets,
} from "./model-input-constraints";
import {
  materializeKernelRunResultGraph,
  persistKernelRunResultGraph,
} from "./kernel-run-canvas-sync";
import {
  extractRebuildSkillPackage,
  extractRebuildText,
  isCompleteRebuildSkillPackage,
  materializeRebuildArtifacts,
  rebuildStageFromNode,
} from "./rebuild-artifacts";
import { executeRebuildCodingStage } from "./rebuild-coding-stage";
import { missingRebuildSections } from "./rebuild-contracts";
import { installRebuildSkill } from "./rebuild-skill-package";
import { transitionKernelRun } from "./task-state-machine";
import { evaluateKernelRun, type ResultEvaluation } from "./result-evaluator";
import { extractFormatTargets, isFormatCriterionText } from "./wish-checks";
import { recordWishExperience, tokenizeIntent } from "./wish-experience";

type RunRow = typeof kernelRuns.$inferSelect;

/** 解析 run.startedAt / ISO 时间；无法解析时返回 NaN */
function parseTimeMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string" || !value.trim()) return Number.NaN;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(iso);
}

/** 返工是格式类失败时，把目标格式回写到节点已有的同名参数上（没有该参数就不硬加，交给提示词约束） */
function applyFormatTargets(
  parameters: Record<string, unknown> | undefined,
  targets: ReturnType<typeof extractFormatTargets>,
) {
  const next: Record<string, unknown> = { ...(parameters ?? {}) };
  if (targets.aspectRatio) {
    for (const key of ["aspectRatio", "aspect_ratio", "ratio"]) {
      if (key in next) next[key] = targets.aspectRatio;
    }
  }
  if (targets.resolution) {
    for (const key of ["resolution", "size"]) {
      if (key in next) next[key] = targets.resolution;
    }
  }
  if (targets.width && "width" in next) next.width = targets.width;
  if (targets.height && "height" in next) next.height = targets.height;
  if (targets.durationSeconds !== undefined) {
    for (const key of ["duration", "durationSeconds", "duration_seconds", "seconds"]) {
      if (key in next) next[key] = targets.durationSeconds;
    }
  }
  return next;
}

function futureMysql(milliseconds: number) {
  return mysqlNow(new Date(Date.now() + milliseconds));
}

async function appendRunEvent(
  runId: string,
  eventType: string,
  payload: Record<string, unknown> = {},
  nodeId?: string,
) {
  const db = await getDb();
  await db.insert(runEvents).values({
    id: `event_${crypto.randomUUID()}`,
    runId,
    eventType,
    nodeId: nodeId ?? null,
    payloadJson: JSON.stringify(payload),
    createdAt: mysqlNow(),
  });
}

const CANVAS_RESULT_PERSIST_RETRY_DELAYS = [0, 150, 500] as const;

async function persistCompletedRunCanvasResults(run: RunRow) {
  if (!run.canvasId) return null;
  const db = await getDb();
  const tasks = await db
    .select()
    .from(kernelTasks)
    .where(eq(kernelTasks.runId, run.id));
  let latestError: unknown;
  for (let index = 0; index < CANVAS_RESULT_PERSIST_RETRY_DELAYS.length; index += 1) {
    const delay = CANVAS_RESULT_PERSIST_RETRY_DELAYS[index];
    if (delay) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      return await persistKernelRunResultGraph({
        runId: run.id,
        canvasId: run.canvasId,
        graphJson: run.graphJson,
        tasks,
      });
    } catch (error) {
      latestError = error;
      if (index + 1 < CANVAS_RESULT_PERSIST_RETRY_DELAYS.length) {
        await appendRunEvent(run.id, "run.canvas_results_persist_retry", {
          attempt: index + 1,
          error: error instanceof Error ? error.message : "Canvas result persistence failed",
        }).catch(() => undefined);
      }
    }
  }
  await appendRunEvent(run.id, "run.canvas_results_persist_failed", {
    attempts: CANVAS_RESULT_PERSIST_RETRY_DELAYS.length,
    error:
      latestError instanceof Error
        ? latestError.message
        : "Canvas result persistence failed",
  }).catch(() => undefined);
  return null;
}

async function desiredState(runId: string) {
  const db = await getDb();
  const [run] = await db
    .select({
      desiredStatus: kernelRuns.desiredStatus,
      status: kernelRuns.status,
    })
    .from(kernelRuns)
    .where(eq(kernelRuns.id, runId))
    .limit(1);
  return run;
}

async function executeQueuedTask(
  run: RunRow,
  node: CanvasNode,
  graph: { nodes: CanvasNode[]; edges: CanvasEdge[] },
  workerId: string,
) {
  const db = await getDb();
  const [task] = await db
    .select()
    .from(kernelTasks)
    .where(
      and(eq(kernelTasks.runId, run.id), eq(kernelTasks.nodeId, node.id)),
    )
    .limit(1);
  if (!task || task.status === "succeeded") return task;
  // 进程崩溃/服务重启会把任务留在 running 且租约过期：这次回收不算一次重试，
  // 否则重启后重跑只会看到“已达到最大重试次数”包装错，真错误被盖掉（2026-09-22 修复）
  const leaseDead =
    task.status === "running" &&
    task.leaseExpiresAt !== null &&
    new Date(task.leaseExpiresAt).getTime() < Date.now();
  const attemptBudget = leaseDead ? Math.max(0, task.attempt - 1) : task.attempt;
  if (attemptBudget >= task.maxAttempts) {
    throw new Error(
      task.error
        ? `节点 ${node.title} 已达到最大重试次数（最后一次错误：${task.error}）`
        : `节点 ${node.title} 已达到最大重试次数`,
    );
  }

  const dependencies = JSON.parse(task.dependenciesJson) as string[];
  const dependencyRows = await db
    .select()
    .from(kernelTasks)
    .where(eq(kernelTasks.runId, run.id));
  const byNode = new Map(dependencyRows.map((item) => [item.nodeId, item]));
  const inputs: KernelUpstreamInput[] = dependencies.map((nodeId) => {
    const dependency = byNode.get(nodeId);
    if (
      !dependency ||
      !["succeeded", "skipped"].includes(dependency.status)
    ) {
      throw new Error(`上游节点 ${nodeId} 尚未完成`);
    }
    const graphNode = graph.nodes.find((item) => item.id === nodeId);
    return {
      nodeId,
      title: graphNode?.title,
      kind: graphNode?.kind,
      output: dependency.outputJson
        ? (JSON.parse(dependency.outputJson) as KernelNodeOutput)
        : null,
    };
  });

  const startedAt = mysqlNow();
  // 原子抢占任务租约：多 Worker / 重入时只有一个能拿到 affectedRows=1，
  // 避免同一节点被并发执行两次产生重复副作用。
  const claim = await mysqlExecute(
    `UPDATE xiaoluo_v2_kernel_tasks
     SET status = 'running',
         attempt = ?,
         lease_owner = ?,
         lease_expires_at = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 60 SECOND),
         input_json = ?,
         error = NULL,
         started_at = ?,
         updated_at = ?
     WHERE id = ?
       AND run_id = ?
       AND status IN ('queued', 'failed', 'running', 'waiting')
       AND (
         lease_owner IS NULL
         OR lease_expires_at IS NULL
         OR lease_expires_at < CURRENT_TIMESTAMP(3)
         OR lease_owner = ?
       )`,
    [
      attemptBudget + 1,
      workerId,
      JSON.stringify(inputs),
      startedAt,
      startedAt,
      task.id,
      run.id,
      workerId,
    ],
  );
  if (claim.affectedRows !== 1) {
    const [latest] = await db
      .select()
      .from(kernelTasks)
      .where(eq(kernelTasks.id, task.id))
      .limit(1);
    if (latest?.status === "succeeded") return latest;
    // 被其他 Worker 持有：本轮让出运行租约，由持有者继续推进
    return { ...(latest ?? task), status: "waiting" };
  }
  await appendRunEvent(
    run.id,
    "task.started",
    { attempt: attemptBudget + 1 },
    node.id,
  );

  const request: KernelNodeRequest = {
    id: node.id,
    title: node.title,
    prompt: node.prompt,
    kind: node.kind,
    capabilityId: node.capabilityId,
    modelId: node.modelId,
    parameters: node.parameters,
  };
  const role = roleForNode(node);

  try {
    const [capability] = await db
      .select({
        capability: packageCapabilities,
        pkg: packages,
      })
      .from(packageCapabilities)
      .innerJoin(packages, eq(packages.id, packageCapabilities.packageId))
      .where(
        and(
          eq(packageCapabilities.id, node.capabilityId),
          packageAvailableToUser(run.workspaceId, run.createdBy),
        ),
      )
      .limit(1);
    if (capability?.capability.inputSchemaJson) {
      try {
        request.instructions = skillInstructionsFromSchema(
          JSON.parse(capability.capability.inputSchemaJson),
        );
      } catch {
        request.instructions = "";
      }
    }
    const pluginPackageId =
      role === "plugin" && typeof node.parameters?.packageId === "string"
        ? node.parameters.packageId
        : "";
    const [pluginPackage] = pluginPackageId
      ? await db
          .select()
          .from(packages)
          .where(
            and(
              eq(packages.id, pluginPackageId),
              eq(packages.workspaceId, run.workspaceId),
              eq(packages.enabled, true),
            ),
          )
          .limit(1)
      : [];
    let model: typeof modelConnections.$inferSelect | undefined;
    if (
      role === "execution" &&
      node.modelId &&
      node.modelId !== "unconfigured"
    ) {
      const modelScopeWorkspaceIds = await sharedModelWorkspaceIds(
        run.workspaceId,
        run.createdBy,
      );
      const [modelRow] = await db
        .select()
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, node.modelId),
            inArray(modelConnections.workspaceId, modelScopeWorkspaceIds),
          ),
        )
        .limit(1);
      if (modelRow) {
        let modelUiSchema: Record<string, unknown> = {};
        try {
          modelUiSchema = JSON.parse(
            modelRow.uiSchemaJson,
          ) as Record<string, unknown>;
        } catch {
          modelUiSchema = {};
        }
        if (
          canAccessRegistryResource({
            scope: modelAccessScope(modelUiSchema),
            createdBy: modelRow.createdBy,
            userId: run.createdBy,
          })
        ) {
          model = modelRow;
        }
      }
    }
    const pkg = role === "plugin" ? pluginPackage : capability?.pkg;
    if (role === "execution" && model?.enabled) {
      const inputValidation = validateModelInputAssets(
        parseModelInputConstraints(
          model.inputConstraintsJson,
          node.kind,
          model.protocol,
        ),
        inputs,
      );
      if (!inputValidation.valid) {
        throw new Error(inputValidation.errors.join("；"));
      }
    }
    const generationJobId =
      role === "execution" && model?.enabled && node.kind !== "text"
        ? `generation_${crypto.randomUUID()}`
        : null;
    if (generationJobId && model) {
      await db.insert(generationJobs).values({
        id: generationJobId,
        workspaceId: run.workspaceId,
        requestedBy: run.createdBy,
        runId: run.id,
        nodeId: node.id,
        kind: node.kind,
        status: "running",
        progress: 10,
        provider: model.id,
        modelConnectionId: model.id,
        inputJson: JSON.stringify({ request, inputs }),
        startedAt: mysqlNow(),
        createdAt: mysqlNow(),
        updatedAt: mysqlNow(),
      });
    }
    let execution: ExecutorResult;
    if (
      role === "execution" &&
      node.parameters?.builtin === "rebuild.artifacts-stage"
    ) {
      if (!run.canvasId) throw new Error("暂存产物缺少 canvasId");
      const bundle = await stageRebuildArtifacts({
        workspaceRoot: brainWorkspaceRoot(run.createdBy),
        canvasId: run.canvasId,
        runId: run.id,
        inputs,
      });
      const staged = stagedBundleToExecutor(bundle);
      execution = staged;
    } else if (
      role === "material" ||
      role === "result" ||
      (role === "execution" &&
        node.parameters?.builtin === "rebuild.result-routing")
    ) {
      execution = executeBuiltin(request, inputs);
    } else if (role === "plugin") {
      if (!pkg) {
        throw new Error("插件运行器尚未绑定可用的 Plugin Package");
      }
      const executePlugin = (pluginInputs: KernelUpstreamInput[]) => {
        if (pkg.runtimeType === "remote-api") {
          return executeRemotePackage(pkg, request, pluginInputs);
        }
        if (pkg.runtimeType === "isolated-worker") {
          return executeIsolatedPackage(pkg, request, pluginInputs);
        }
        if (pkg.runtimeType === "sandbox-ui") {
          throw new Error("UI 沙盒插件不能作为后端自动化运行器执行");
        }
        throw new Error("该插件没有可执行的远程或隔离运行时");
      };
      const batchMode = batchModeForNode(node);
      if (batchMode === "each" && inputs.length > 1) {
        const items = await Promise.all(
          inputs.map(async (input) => ({
            inputNodeId: input.nodeId,
            execution: await executePlugin([input]),
          })),
        );
        execution = {
          executor: `plugin:${pkg.id}:batch-each`,
          result: `插件已逐项处理 ${items.length} 个输入素材`,
          output: {
            type: "json",
            text: `已完成 ${items.length} 个素材的批处理`,
            data: {
              mode: "each",
              items: items.map((item) => ({
                inputNodeId: item.inputNodeId,
                result: item.execution.result,
                output: item.execution.output,
              })),
            },
            executor: `plugin:${pkg.id}:batch-each`,
          },
        };
      } else {
        execution = await executePlugin(inputs);
      }
    } else {
      validateRuntimeModel(capability?.capability, model, node.kind);
      if (
        capability?.capability.executionMode === "remote" &&
        pkg?.enabled &&
        pkg.runtimeType === "remote-api"
      ) {
        execution = await executeRemotePackage(pkg, request, inputs);
      } else if (model?.enabled) {
        const stage = rebuildStageFromNode(node.id);
        if (
          stage === 5 &&
          node.parameters?.requiresSpecConfirm &&
          node.parameters?.pipelineKind === "rebuild"
        ) {
          const confirmRows = await mysqlRows<
            { output_json: string | null } & RowDataPacket
          >(
            `SELECT t.output_json
               FROM xiaoluo_v2_kernel_tasks t
               JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
              WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_04%'
                AND t.status = 'succeeded'
              ORDER BY t.completed_at DESC
              LIMIT 1`,
            [run.canvasId],
          );
          const confirmedText = extractRebuildText(confirmRows[0]?.output_json);
          if (!/## 人工确认[\s\S]{0,800}结论：确认/.test(confirmedText)) {
            throw new Error("第④站规格尚未人工确认：先在运行详情点“确认规格”，再重跑第⑤站");
          }
        }
        const isCodingStage =
          stage === 5 &&
          node.parameters?.executionMode === "coding-session";
        if (isCodingStage && model?.enabled) {
          const upstreamText = inputs
            .map((input) => extractRebuildText(JSON.stringify(input.output)))
            .filter((item) => item.trim())
            .join("\n\n");
          const codingOutput = await executeRebuildCodingStage({
            runId: run.id,
            canvasId: run.canvasId ?? "",
            userId: run.createdBy ?? "system",
            modelId: model.id,
            permissionMode:
              typeof node.parameters?.permissionMode === "string"
                ? (node.parameters.permissionMode as "default" | "auto" | "full")
                : "default",
            intent: typeof node.parameters?.intent === "string" ? node.parameters.intent : undefined,
            upstream: upstreamText,
            nodePrompt: node.prompt ?? undefined,
          });
          const fileCount = Array.isArray((codingOutput.data as { files?: unknown[] })?.files)
            ? ((codingOutput.data as { files: unknown[] }).files.length)
            : 0;
          execution = {
            executor: `rebuild:coding-session:${model.id}`,
            result: `第⑤站编程会话完成：${fileCount} 个文件已落盘`,
            output: codingOutput,
          };
        } else {
          execution = await invokeRoutedModel(
            model.id,
            request,
            inputs,
            {
              workspaceId: run.workspaceId,
              userId: run.createdBy,
              runId: run.id,
              nodeId: node.id,
            },
          );
        }
      } else {
        throw new Error("节点需要选择已启用且兼容的模型后才能执行");
      }
    }
    if (node.parameters?.pipelineKind === "rebuild") {
      const contract = node.parameters.outputContract as
        | Parameters<typeof missingRebuildSections>[1]
        | undefined;
      const text = execution.output.text ?? "";
      const missing = missingRebuildSections(text, contract);
      if (missing.length) {
        throw new Error(
          `第${rebuildStageFromNode(node.id) || "?"}站输出缺少合同章节：${missing.join(" / ")}`,
        );
      }
    }
    if (
      role !== "material" &&
      role !== "result" &&
      !execution.asyncJob &&
      !execution.output.preview &&
      (execution.output.assetUrl || execution.output.text)
    ) {
      let bytes: ArrayBuffer;
      let mimeType: string;
      if (execution.output.assetUrl) {
        const response = await fetchExternalEndpoint(
          execution.output.assetUrl,
          {},
          60_000,
        );
        if (!response.ok) {
          throw new Error(`无法读取生成结果：HTTP ${response.status}`);
        }
        bytes = await readResponseBytesLimited(response, MAX_FILE_BYTES);
        mimeType = artifactFormat(
          node.kind,
          response.headers.get("content-type"),
        ).mimeType;
      } else {
        bytes = new TextEncoder().encode(execution.output.text ?? "").buffer;
        mimeType = artifactFormat("text").mimeType;
      }
      const asset = await storeAsset(await getDb(), await getFileBucket(), {
        workspaceId: run.workspaceId,
        name: artifactName(node.title, node.kind, mimeType),
        mimeType,
        bytes,
        tags: [node.kind, "AI 生成"],
        description: (execution.output.text ?? execution.result).slice(0, 500),
        sourceType: "kernel-output",
        sourceRef: generationJobId ?? `${run.id}:${node.id}`,
        metadata: {
          runId: run.id,
          nodeId: node.id,
          executor: execution.executor,
        },
      });
      for (const input of inputs) {
        const sourceAssetId =
          input.output &&
          typeof input.output === "object" &&
          "data" in input.output &&
          (input.output as { data?: unknown }).data &&
          typeof (input.output as { data: unknown }).data === "object"
            ? String(
                (
                  (input.output as { data: Record<string, unknown> }).data
                    .assetId ?? ""
                ),
              )
            : "";
        if (sourceAssetId) {
          await db.insert(assetRelations).values({
            id: `relation_${crypto.randomUUID()}`,
            fromAssetId: sourceAssetId,
            toAssetId: asset.id,
            relationType: "generated-from",
            metadataJson: JSON.stringify({ runId: run.id, nodeId: node.id }),
            createdAt: mysqlNow(),
          });
        }
      }
      execution = {
        ...execution,
        output: {
          ...execution.output,
          assetUrl:
            node.kind === "text"
              ? execution.output.assetUrl
              : asset.contentUrl,
          data: {
            assetId: asset.id,
            assetUri: asset.uri,
            source: execution.output.data ?? null,
          },
        },
      };
    }
    const completedAt = mysqlNow();
    if (generationJobId && model) {
      const data =
        execution.output.data &&
        typeof execution.output.data === "object"
          ? (execution.output.data as Record<string, unknown>)
          : {};
      await db
        .update(generationJobs)
        .set({
          status: execution.asyncJob ? "submitted" : "succeeded",
          progress: execution.asyncJob?.progress ?? 100,
          provider:
            "actualModelId" in execution
              ? String(execution.actualModelId)
              : model.id,
          modelConnectionId:
            "actualModelId" in execution
              ? String(execution.actualModelId)
              : model.id,
          externalJobId:
            execution.asyncJob?.externalJobId ??
            (typeof data.id === "string"
              ? data.id
              : typeof data.jobId === "string"
                ? data.jobId
                : null),
          pollUrl: execution.asyncJob?.pollUrl ?? null,
          cancelUrl: execution.asyncJob?.cancelUrl ?? null,
          providerStatus: execution.asyncJob?.providerStatus ?? "succeeded",
          nextPollAt: execution.asyncJob
            ? futureMysql(2_000)
            : null,
          outputJson: JSON.stringify(execution.output),
          ...(execution.asyncJob ? {} : { completedAt }),
          updatedAt: completedAt,
        })
        .where(eq(generationJobs.id, generationJobId));
    }
    await db
      .update(kernelTasks)
      .set({
        status: execution.asyncJob ? "waiting" : "succeeded",
        outputJson: JSON.stringify({
          ...execution.output,
          result: execution.result,
        }),
        executor: execution.executor,
        completedAt: execution.asyncJob ? null : completedAt,
        updatedAt: completedAt,
        leaseOwner: null,
        leaseExpiresAt: null,
      })
      .where(eq(kernelTasks.id, task.id));
    await appendRunEvent(
      run.id,
      execution.asyncJob ? "task.submitted" : "task.succeeded",
      {
        executor: execution.executor,
        ...(execution.asyncJob
          ? { externalJobId: execution.asyncJob.externalJobId }
          : {}),
      },
      node.id,
    );
    return {
      ...task,
      status: execution.asyncJob ? "waiting" : "succeeded",
      outputJson: JSON.stringify({
        ...execution.output,
        result: execution.result,
      }),
    };
  } catch (error) {
    const failedAt = mysqlNow();
    const message = error instanceof Error ? error.message : "节点执行失败";
    await db
      .update(generationJobs)
      .set({
        status: "failed",
        error: message,
        completedAt: failedAt,
        updatedAt: failedAt,
      })
      .where(
        and(
          eq(generationJobs.runId, run.id),
          eq(generationJobs.nodeId, node.id),
          eq(generationJobs.status, "running"),
        ),
      );
    await db
      .update(kernelTasks)
      .set({
        status: "failed",
        error: message,
        completedAt: failedAt,
        updatedAt: failedAt,
        leaseOwner: null,
        leaseExpiresAt: null,
      })
      .where(eq(kernelTasks.id, task.id));
    await appendRunEvent(run.id, "task.failed", { error: message }, node.id);
    throw error;
  }
}

async function executeTaskWithFailurePolicy(
  run: RunRow,
  node: CanvasNode,
  graph: { nodes: CanvasNode[]; edges: CanvasEdge[] },
  workerId: string,
) {
  const policy = String(node.parameters?.failurePolicy ?? "stop");
  const maxAttempts = Math.min(
    5,
    Math.max(1, Number(node.parameters?.retryLimit ?? 3) || 3),
  );
  let latestError: unknown;
  const allowedAttempts = policy === "retry" ? maxAttempts : 1;
  for (let attempt = 0; attempt < allowedAttempts; attempt += 1) {
    try {
      return await executeQueuedTask(run, node, graph, workerId);
    } catch (error) {
      latestError = error;
      if (attempt + 1 < allowedAttempts) {
        await appendRunEvent(
          run.id,
          "task.retrying",
          {
            attempt: attempt + 1,
            error: error instanceof Error ? error.message : "节点执行失败",
          },
          node.id,
        );
      }
    }
  }
  if (policy === "skip") {
    const db = await getDb();
    const skippedAt = mysqlNow();
    await db
      .update(kernelTasks)
      .set({
        status: "skipped",
        error:
          latestError instanceof Error ? latestError.message : "节点执行失败",
        completedAt: skippedAt,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: skippedAt,
      })
      .where(
        and(eq(kernelTasks.runId, run.id), eq(kernelTasks.nodeId, node.id)),
      );
    await appendRunEvent(
      run.id,
      "task.skipped",
      {
        error:
          latestError instanceof Error ? latestError.message : "节点执行失败",
      },
      node.id,
    );
    return { status: "skipped" };
  }
  throw latestError;
}

export async function dispatchKernelRun(runId: string, userId: string) {
  const db = await getDb();
  const [run] = await db
    .select()
    .from(kernelRuns)
    .where(and(eq(kernelRuns.id, runId), eq(kernelRuns.createdBy, userId)))
    .limit(1);
  if (!run) throw new Response("Run not found", { status: 404 });
  if (["succeeded", "canceled"].includes(run.status)) {
    return readKernelRun(runId, userId);
  }

  const workerId = `worker_${crypto.randomUUID()}`;
  const lease = await mysqlExecute(
    `UPDATE xiaoluo_v2_kernel_runs
     SET lease_owner = ?,
         lease_expires_at = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 90 SECOND),
         heartbeat_at = CURRENT_TIMESTAMP(3),
         started_at = COALESCE(started_at, CURRENT_TIMESTAMP(3)),
         updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ?
       AND created_by = ?
        AND desired_status = 'running'
        AND status IN ('queued', 'running', 'waiting', 'paused', 'failed')
       AND (
         lease_owner IS NULL
         OR lease_expires_at < CURRENT_TIMESTAMP(3)
         OR lease_owner = ?
       )`,
    [workerId, runId, userId, workerId],
  );
  if (lease.affectedRows !== 1) return readKernelRun(runId, userId);

  await transitionKernelRun({
    runId,
    to: "running",
    reason: "lease.claimed",
    actor: "kernel-worker",
  });
  await appendRunEvent(runId, "run.started", { workerId });
  const graph = JSON.parse(run.graphJson) as {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    wish?: WishSpec | null;
    metadata?: Record<string, unknown>;
  };
  const workflow = compileWorkflow(graph.nodes, graph.edges);
  let failure: Error | null = null;
  let evaluation: ResultEvaluation | null = null;
  // 愿望单语义验收未通过时的自动返工轮数上限（默认 1 轮，可用环境变量 WISH_MAX_REWORK 调整）
  const reworkMax = Math.max(
    0,
    Math.min(
      4,
      Number(graph.metadata?.maxRework ?? process.env.WISH_MAX_REWORK ?? 1) || 0,
    ),
  );
  let reworkCount = Math.max(0, Number(graph.metadata?.reworkCount ?? 0) || 0);
  // 返工总时长预算（默认 15 分钟，可用 WISH_REWORK_BUDGET_MS 调整；0 视为不限）
  const reworkBudgetMs = Math.max(
    0,
    Number(
      graph.metadata?.reworkBudgetMs ?? process.env.WISH_REWORK_BUDGET_MS ?? 15 * 60 * 1000,
    ) || 0,
  );

  for (let round = 0; ; round += 1) {
    failure = null;
    evaluation = null;
    for (const level of workflow.levels) {
    const current = await desiredState(runId);
    if (!current || current.desiredStatus === "canceled") {
      await db
        .update(kernelTasks)
        .set({ status: "canceled", updatedAt: mysqlNow() })
        .where(
          and(
            eq(kernelTasks.runId, runId),
            eq(kernelTasks.status, "queued"),
          ),
        );
      await transitionKernelRun({
        runId,
        to: "canceled",
        reason: "desired_state.canceled",
        actor: "kernel-worker",
        patch: {
          completedAt: mysqlNow(),
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
      await appendRunEvent(runId, "run.canceled");
      return readKernelRun(runId, userId);
    }
    if (current.desiredStatus === "paused") {
      await transitionKernelRun({
        runId,
        to: "paused",
        reason: "desired_state.paused",
        actor: "kernel-worker",
        patch: { leaseOwner: null, leaseExpiresAt: null },
      });
      await appendRunEvent(runId, "run.paused");
      return readKernelRun(runId, userId);
    }

    // 长任务（如数分钟文本生成）会超过 90 秒 run 租约：等待本层期间定时续租，
    // 否则 worker/tick 误判租约过期二次派发，同节点被并发执行（2026-09-22 修复）
    const leaseKeepAlive = setInterval(() => {
      void mysqlExecute(
        `UPDATE xiaoluo_v2_kernel_runs
         SET lease_expires_at = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 90 SECOND),
             heartbeat_at = CURRENT_TIMESTAMP(3),
             updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ?
           AND desired_status = 'running'`,
        [runId],
      ).catch(() => undefined);
    }, 30_000);
    let settled: PromiseSettledResult<
      Awaited<ReturnType<typeof executeTaskWithFailurePolicy>>
    >[];
    try {
      settled = await Promise.allSettled(
        level.map(async (nodeId) => {
          const node = graph.nodes.find((item) => item.id === nodeId);
          if (!node) throw new Error(`节点 ${nodeId} 不存在`);
          return executeTaskWithFailurePolicy(run, node, graph, workerId);
        }),
      );
    } finally {
      clearInterval(leaseKeepAlive);
    }
    const rejected = settled.find(
      (item): item is PromiseRejectedResult => item.status === "rejected",
    );
    if (rejected) {
      failure =
        rejected.reason instanceof Error
          ? rejected.reason
          : new Error("工作流执行失败");
      break;
    }
    const waiting = settled.some(
      (item) =>
        item.status === "fulfilled" && item.value?.status === "waiting",
    );
    if (waiting) {
      await transitionKernelRun({
        runId,
        to: "waiting",
        reason: "task.async_waiting",
        actor: "kernel-worker",
        patch: {
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: mysqlNow(),
        },
      });
      await appendRunEvent(runId, "run.waiting");
      return readKernelRun(runId, userId);
    }
    await db
      .update(kernelRuns)
      .set({
        heartbeatAt: mysqlNow(),
        leaseExpiresAt: futureMysql(90_000),
        updatedAt: mysqlNow(),
      })
      .where(eq(kernelRuns.id, runId));
    }

    try {
      evaluation = await evaluateKernelRun(runId);
    } catch (error) {
      evaluation = {
        runId,
        passed: false,
        score: 0,
        checks: [],
        issues: [
          {
            code: "evaluator.failed",
            message:
              error instanceof Error ? error.message : "Result Evaluator 执行失败",
            severity: "error",
          },
        ],
        evaluatedAt: new Date().toISOString(),
      };
    }
    if (!failure && !evaluation.passed) {
      // 只有“愿望单验收标准未通过”且没有结构性问题时，才走自动返工；否则直接判失败
      const wishFailures = evaluation.issues.filter(
        (issue) => issue.code === "wish.criterion_failed",
      );
      const hasOtherErrors = evaluation.issues.some(
        (issue) =>
          issue.severity === "error" && issue.code !== "wish.criterion_failed",
      );
      if (!hasOtherErrors && wishFailures.length > 0 && reworkCount < reworkMax) {
        const failedCriteria =
          evaluation.wish?.failed ??
          wishFailures.map((issue, index) => ({
            id: `crit_${index + 1}`,
            text: issue.message,
            reason: "未通过",
            via: undefined as "deterministic" | "model" | undefined,
          }));
        // 返工分类型：全部是格式/时长/尺寸类确定性失败 → 格式返工（回写目标参数）；其余 → 内容返工（追加反馈重跑）
        const reworkType =
          failedCriteria.length > 0 &&
          failedCriteria.every(
            (item) => item.via === "deterministic" && isFormatCriterionText(item.text),
          )
            ? "format"
            : "content";
        const reworkStartedAt =
          typeof graph.metadata?.reworkStartedAt === "string"
            ? graph.metadata.reworkStartedAt
            : null;
        const anchorMs = parseTimeMs(reworkStartedAt ?? run.startedAt);
        const elapsedMs = Number.isFinite(anchorMs) ? Date.now() - anchorMs : 0;
        const budgetExhausted = reworkBudgetMs > 0 && elapsedMs >= reworkBudgetMs;
        if (budgetExhausted) {
          await appendRunEvent(runId, "run.rework.skipped", {
            reason: "budget_exhausted",
            round: reworkCount,
            elapsedMs,
            budgetMs: reworkBudgetMs,
          });
        } else {
        reworkCount += 1;
        const targets =
          reworkType === "format"
            ? extractFormatTargets(failedCriteria.map((item) => item.text))
            : {};
        const header =
          reworkType === "format"
            ? "【格式返工】上一轮产出的格式硬约束未达标，必须严格按下面的目标值重新生成，不要改动其他已通过的内容："
            : "【验收返工】上一轮产出未通过以下验收标准，请有针对性地修改后重新产出：";
        const feedback = [
          header,
          ...failedCriteria.map(
            (item, index) =>
              `${index + 1}. ${item.text}（未通过原因：${item.reason}）`,
          ),
          reworkType === "format" && Object.keys(targets).length
            ? `格式目标值：${JSON.stringify(targets)}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        graph.nodes = graph.nodes.map((node) => {
          if (roleForNode(node) !== "execution") return node;
          if (node.parameters?.builtin) return node;
          const base =
            typeof node.parameters?.wishBasePrompt === "string"
              ? node.parameters.wishBasePrompt
              : node.prompt;
          const patched =
            reworkType === "format"
              ? applyFormatTargets(node.parameters, targets)
              : { ...(node.parameters ?? {}) };
          return {
            ...node,
            prompt: `${base}\n\n${feedback}`,
            parameters: {
              ...patched,
              wishBasePrompt: base,
              wishReworkCount: reworkCount,
              ...(reworkType === "format" ? { wishFormatTargets: targets } : {}),
            },
          };
        });
        const history = Array.isArray(graph.metadata?.reworkHistory)
          ? (graph.metadata.reworkHistory as unknown[])
          : [];
        graph.metadata = {
          ...(graph.metadata ?? {}),
          reworkCount,
          maxRework: reworkMax,
          reworkStartedAt: reworkStartedAt ?? new Date().toISOString(),
          reworkHistory: [
            ...history,
            {
              round: reworkCount,
              type: reworkType,
              criteria: failedCriteria.map((item) => item.id),
              ...(Object.keys(targets).length ? { targets } : {}),
              at: new Date().toISOString(),
            },
          ],
        };
        await db
          .update(kernelRuns)
          .set({
            graphJson: JSON.stringify(graph),
            updatedAt: mysqlNow(),
          })
          .where(eq(kernelRuns.id, runId));
        const reworkNodeIds = graph.nodes
          .filter((node) => {
            const role = roleForNode(node);
            return role === "execution" || role === "result";
          })
          .map((node) => node.id);
        if (reworkNodeIds.length) {
          await db
            .update(kernelTasks)
            .set({
              status: "queued",
              attempt: 0,
              error: null,
              outputJson: null,
              inputJson: null,
              startedAt: null,
              completedAt: null,
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: mysqlNow(),
            })
            .where(
              and(
                eq(kernelTasks.runId, runId),
                inArray(kernelTasks.nodeId, reworkNodeIds),
              ),
            );
        }
        await appendRunEvent(runId, "run.rework.scheduled", {
          round: reworkCount,
          type: reworkType,
          criteria: failedCriteria.map((item) => item.id),
          ...(Object.keys(targets).length ? { targets } : {}),
          feedback,
        });
        continue;
        }
      }
      failure = new Error(
        `结果评估未通过：${evaluation.issues
          .filter((issue) => issue.severity === "error")
          .map((issue) => issue.message)
          .join("；")}`,
      );
    }
    break;
  }

  const completedAt = mysqlNow();
  if (failure) {
    await db
      .update(kernelTasks)
      .set({
        status: "skipped",
        error: `因上游节点失败未执行：${failure.message}`,
        completedAt,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: completedAt,
      })
      .where(
        and(eq(kernelTasks.runId, runId), eq(kernelTasks.status, "queued")),
      );
  }
  const finalState = failure ? "failed" : "succeeded";
  await transitionKernelRun({
    runId,
    to: finalState,
    reason: failure ? "run.failed" : "run.succeeded",
    actor: "kernel-worker",
    patch: {
      error: failure?.message ?? null,
      completedAt,
      leaseOwner: null,
      leaseExpiresAt: null,
    },
  });
  await appendRunEvent(
    runId,
    failure ? "run.failed" : "run.succeeded",
    failure ? { error: failure.message } : {},
  );
  // 经验沉淀：把这次运行的结果（成功做法 / 返工记录 / 失败踩坑）写进愿望经验表，下次规划同类愿望时参考
  try {
    const wishGoal = graph.wish?.goal;
    if (wishGoal) {
      const executionNodes = graph.nodes.filter(
        (node) => roleForNode(node) === "execution",
      );
      const taskSummary = executionNodes
        .map((node) => `${node.title}(${node.capabilityId || node.kind})`)
        .slice(0, 8)
        .join(" → ");
      const reworkHistory = Array.isArray(graph.metadata?.reworkHistory)
        ? (graph.metadata.reworkHistory as Array<Record<string, unknown>>)
        : [];
      const reworkTypes = reworkHistory
        .map((item) => String(item.type ?? ""))
        .filter(Boolean);
      const failedItems = evaluation?.wish?.failed ?? [];
      const reworkNote =
        reworkCount > 0
          ? `经 ${reworkCount} 轮返工（${reworkTypes.join("/") || "content"}）后`
          : "";
      const tasksPayload = executionNodes.map((node) => ({
        title: node.title,
        capability: node.capabilityId || node.kind,
      }));
      if (failure) {
        await recordWishExperience({
          workspaceId: run.workspaceId,
          kind: reworkCount > 0 ? "rework" : "failure",
          intent: wishGoal,
          summary: [
            `愿望「${wishGoal}」${reworkNote}未通过验收`,
            failedItems.length
              ? `未通过：${failedItems
                  .map((item) => `${item.text}（${item.reason.slice(0, 60)}）`)
                  .join("；")}`
              : failure.message.slice(0, 180),
            taskSummary ? `涉及任务：${taskSummary}` : "",
          ]
            .filter(Boolean)
            .join("；"),
          payload: {
            tags: tokenizeIntent(wishGoal).slice(0, 24),
            reworkHistory,
            failed: failedItems,
            tasks: tasksPayload,
          },
          score: 0,
        }).catch(() => undefined);
      } else {
        await recordWishExperience({
          workspaceId: run.workspaceId,
          kind: reworkCount > 0 ? "rework" : "success",
          intent: wishGoal,
          summary: [
            `愿望「${wishGoal}」${reworkNote}通过验收`,
            taskSummary ? `有效任务：${taskSummary}` : "",
            reworkHistory.length
              ? `返工原因：${reworkHistory
                  .map(
                    (item) =>
                      `${String(item.type ?? "")}:${
                        Array.isArray(item.criteria)
                          ? (item.criteria as string[]).join(",")
                          : ""
                      }`,
                  )
                  .join("；")}`
              : "",
          ]
            .filter(Boolean)
            .join("；"),
          payload: {
            tags: tokenizeIntent(wishGoal).slice(0, 24),
            reworkHistory,
            tasks: tasksPayload,
          },
          score: 1,
        }).catch(() => undefined);
      }
    }
  } catch {
    // 经验写入失败不影响 run 结果
  }
  if (!failure) {
    await persistCompletedRunCanvasResults(run);
    try {
      const artifacts = await materializeRebuildArtifacts({
        canvasId: run.canvasId,
        graphJson: run.graphJson,
        workspaceId: run.workspaceId,
      });
      if (artifacts) {
        await appendRunEvent(runId, "run.artifacts.exported", {
          dir: artifacts.dir,
          stages: artifacts.stages.map((stage) => ({
            stage: stage.stage,
            file: stage.file,
            chars: stage.chars,
          })),
        });
      }
    } catch (error) {
      await appendRunEvent(runId, "run.artifacts.failed", {
        error: error instanceof Error ? error.message : "产物导出失败",
      });
    }
    const completedTasks = await db
      .select()
      .from(kernelTasks)
      .where(eq(kernelTasks.runId, runId));
    const stage7Candidates = completedTasks.filter(
      (task) =>
        task.nodeId.includes("rebuild_07") &&
        task.status === "succeeded" &&
        Boolean(task.outputJson),
    );
    let stage7 = stage7Candidates[0];
    let stage7Package: ReturnType<typeof extractRebuildSkillPackage> | null = null;
    if (stage7) {
      stage7Package = extractRebuildSkillPackage(extractRebuildText(stage7.outputJson));
    }
    for (const candidate of stage7Candidates) {
      const parsed = extractRebuildSkillPackage(
        extractRebuildText(candidate.outputJson),
      );
      if (isCompleteRebuildSkillPackage(parsed)) {
        stage7 = candidate;
        stage7Package = parsed;
        break;
      }
    }
    if (run.canvasId && stage7) {
      try {
        if (!stage7Package || !isCompleteRebuildSkillPackage(stage7Package)) {
          await appendRunEvent(runId, "run.skill-package.skipped", {
            nodeId: stage7.nodeId,
            reason: "第⑦站输出不含完整 SKILL.md 和画布模板",
          });
        } else {
          const canvasRows = await mysqlRows<{ title: string } & RowDataPacket>(
            `SELECT title FROM xiaoluo_v2_canvases WHERE id = ? LIMIT 1`,
            [run.canvasId],
          );
          const installed = await installRebuildSkill({
            workspaceId: run.workspaceId,
            userId: run.createdBy,
            canvasId: run.canvasId,
            canvasTitle: canvasRows[0]?.title ?? "七站重建",
            instructions: stage7Package.skill,
            templateYaml: stage7Package.canvasTemplate,
          });
          await appendRunEvent(runId, "run.skill-package.installed", {
            ...installed,
            packageName: stage7Package.packageName,
            nodeId: stage7.nodeId,
          });
        }
      } catch (error) {
        await appendRunEvent(runId, "run.skill-package.failed", {
          error: error instanceof Error ? error.message : "Skill 包安装失败",
        });
      }
    }
  }
  return readKernelRun(runId, userId);
}

export async function readKernelRun(runId: string, userId: string) {
  const db = await getDb();
  const [run, tasks, events] = await Promise.all([
    db
      .select()
      .from(kernelRuns)
      .where(and(eq(kernelRuns.id, runId), eq(kernelRuns.createdBy, userId)))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    db
      .select()
      .from(kernelTasks)
      .where(eq(kernelTasks.runId, runId))
      .orderBy(kernelTasks.updatedAt),
    db
      .select()
      .from(runEvents)
      .where(eq(runEvents.runId, runId))
      .orderBy(runEvents.createdAt),
  ]);
  if (!run) throw new Response("Run not found", { status: 404 });
  let canvasRevision: number | null = null;
  let canvasPersistenceError: string | null = null;
  let canvasResultGraph: ReturnType<
    typeof materializeKernelRunResultGraph
  > | null = null;
  if (run.status === "succeeded" && run.canvasId) {
    canvasResultGraph = materializeKernelRunResultGraph({
      runId: run.id,
      graphJson: run.graphJson,
      tasks,
    });
    try {
      canvasRevision = await persistKernelRunResultGraph({
        runId: run.id,
        canvasId: run.canvasId,
        graphJson: run.graphJson,
        tasks,
      });
    } catch (error) {
      canvasPersistenceError =
        error instanceof Error ? error.message : "画布结果保存失败";
    }
  }
  return {
    run,
    tasks,
    events,
    canvasRevision,
    canvasPersistenceError,
    canvasResultGraph,
  };
}
