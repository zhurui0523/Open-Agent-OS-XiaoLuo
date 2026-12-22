/**
 * 验收器校准档案：.data/evaluator-calibration/{workspaceId}.json
 * 保存最近一次与最近 5 次校准摘要，供面板/复盘追踪验收准确率漂移。
 */

import path from "node:path";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { EvaluatorCalibrationReport } from "./evaluator-calibration";

const DATA_DIR = path.join(process.cwd(), ".data", "evaluator-calibration");

function safePart(value: string): string {
  return (
    String(value ?? "")
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/^\.+/, "_") || "_"
  );
}

function fileFor(workspaceId: string): string {
  return path.join(DATA_DIR, safePart(workspaceId) + ".json");
}

export interface CalibrationArchive {
  latest: EvaluatorCalibrationReport | null;
  history: Array<{
    ranAt: string;
    deterministicAccuracy: number;
    semanticRan: boolean;
    semanticAccuracy: number | null;
    semanticModelId?: string;
  }>;
}

export function readCalibrationArchive(workspaceId: string): CalibrationArchive {
  try {
    const parsed = JSON.parse(readFileSync(fileFor(workspaceId), "utf8")) as Partial<CalibrationArchive>;
    return {
      latest: parsed.latest && typeof parsed.latest === "object" ? parsed.latest : null,
      history: Array.isArray(parsed.history) ? parsed.history.slice(-5) : [],
    };
  } catch {
    return { latest: null, history: [] };
  }
}

export function saveCalibrationReport(
  workspaceId: string,
  report: EvaluatorCalibrationReport,
): CalibrationArchive {
  const previous = readCalibrationArchive(workspaceId);
  const history = [
    ...previous.history,
    {
      ranAt: report.ranAt,
      deterministicAccuracy: report.deterministic.accuracy,
      semanticRan: report.semantic.ran,
      semanticAccuracy: report.semantic.ran ? report.semantic.accuracy : null,
      ...(report.semantic.modelId ? { semanticModelId: report.semantic.modelId } : {}),
    },
  ].slice(-5);
  const archive: CalibrationArchive = { latest: report, history };
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const file = fileFor(workspaceId);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(archive, null, 2), "utf8");
    renameSync(tmp, file);
  } catch {
    // 历史落盘失败不阻断校准结果返回
  }
  return archive;
}