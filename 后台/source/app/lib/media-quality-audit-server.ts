/**
 * 媒体视觉质量抽检服务端封装：挑选支持图片输入的健康文本模型，
 * 复用内核 executeModel 的多模态素材通道完成抽检。
 */

import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../db";
import { modelConnections } from "../../db/schema";
import { executeModel } from "./kernel-executors";
import { parseModelInputConstraints } from "./model-input-constraints";
import { modelResponseText } from "./model-response";
import { isTextModelConnection } from "./text-model";
import type { MediaFact } from "./wish-checks";
import {
  buildMediaVisualAuditPrompt,
  parseMediaVisualVerdicts,
  selectMediaVisualSamples,
  summarizeMediaVisualAudit,
  unavailableMediaVisualAudit,
  type MediaVisualAuditResult,
} from "./media-quality-audit";

type MediaModelRow = typeof modelConnections.$inferSelect;

export interface MediaVisualAuditParams {
  workspaceId: string;
  media: MediaFact[];
  criteria?: string[];
  goal?: string;
  limit?: number;
}

/** 模型连接必须同时是文本协议且显式配置了图片输入额度，才允许用来查看图片 */
export function isVisionCapableTextModel(row: {
  protocol?: string | null;
  modalitiesJson?: unknown;
  inputConstraintsJson?: string | null;
  name?: string | null;
}) {
  if (!isTextModelConnection(row)) return false;
  const constraints = parseModelInputConstraints(
    row.inputConstraintsJson,
    "text",
    row.protocol ?? undefined,
    row.name ?? undefined,
  );
  return constraints.maxTotal > 0 && constraints.maxByType.image > 0;
}

/** 取工作区里最近更新的可用视觉文本模型；没有则返回 null（由调用方如实报不可用） */
export async function pickWorkspaceVisionModel(workspaceId: string) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(modelConnections)
    .where(
      and(
        eq(modelConnections.workspaceId, workspaceId),
        eq(modelConnections.enabled, true),
        eq(modelConnections.state, "healthy"),
      ),
    )
    .orderBy(desc(modelConnections.updatedAt));
  return rows.find((row) => isVisionCapableTextModel(row)) ?? null;
}

export async function auditWorkspaceMediaVisuals(
  params: MediaVisualAuditParams,
  deps?: {
    pickModel?: (workspaceId: string) => Promise<MediaModelRow | null>;
    runModel?: typeof executeModel;
  },
): Promise<MediaVisualAuditResult> {
  const totalImages = params.media.filter(
    (item) => item.kind === "image" && Boolean(item.url?.trim()),
  ).length;
  const samples = selectMediaVisualSamples(params.media, params.limit);
  if (!samples.length) {
    return unavailableMediaVisualAudit(
      "交付物中没有可抽检的图片素材",
      totalImages,
    );
  }
  let model: MediaModelRow | null = null;
  try {
    model = await (deps?.pickModel ?? pickWorkspaceVisionModel)(params.workspaceId);
  } catch (error) {
    return unavailableMediaVisualAudit(
      `读取模型配置失败：${error instanceof Error ? error.message : String(error)}`,
      totalImages,
    );
  }
  if (!model) {
    return unavailableMediaVisualAudit(
      "当前工作区没有已启用且支持图片输入的健康文本模型",
      totalImages,
    );
  }
  const runModel = deps?.runModel ?? executeModel;
  const prompt = buildMediaVisualAuditPrompt(samples, {
    criteria: params.criteria,
    goal: params.goal,
  });
  try {
    const executed = await runModel(
      model,
      {
        id: "media_visual_audit",
        title: "媒体视觉质量抽检",
        prompt,
        kind: "text",
        capabilityId: "system.media-visual-audit",
        modelId: model.id,
      },
      samples.map((sample) => ({
        nodeId: `media_visual_${sample.index}`,
        title: `待检图片 ${sample.index}`,
        kind: "image" as const,
        output: {
          url: sample.url,
          ...(sample.width ? { width: sample.width } : {}),
          ...(sample.height ? { height: sample.height } : {}),
        },
      })),
      undefined,
      { workspaceId: params.workspaceId },
    );
    const raw =
      modelResponseText(executed.output) ??
      (typeof executed.result === "string" ? executed.result : "");
    if (!raw.trim()) {
      const verdicts = samples.map((sample) => ({
        index: sample.index,
        passed: false,
        score: 0,
        issues: ["视觉抽检模型返回为空"],
        reason: "未获得有效判定，按未通过处理",
      }));
      return summarizeMediaVisualAudit(verdicts, {
        totalImages,
        sampled: samples.length,
        modelId: model.id,
      });
    }
    const verdicts = parseMediaVisualVerdicts(raw, samples);
    return summarizeMediaVisualAudit(verdicts, {
      totalImages,
      sampled: samples.length,
      modelId: model.id,
    });
  } catch (error) {
    return unavailableMediaVisualAudit(
      `视觉抽检模型调用失败：${error instanceof Error ? error.message : String(error)}`,
      totalImages,
    );
  }
}