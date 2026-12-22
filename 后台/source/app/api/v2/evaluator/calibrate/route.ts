import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { pickWorkspaceTextModel } from "../../../../lib/text-model";
import { executeModel } from "../../../../lib/kernel-executors";
import {
  formatCalibrationSummary,
  runEvaluatorCalibration,
} from "../../../../lib/evaluator-calibration";
import {
  readCalibrationArchive,
  saveCalibrationReport,
} from "../../../../lib/evaluator-calibration-store";

function errorResponse(error: unknown, status = 500) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "验收器校准失败" },
    { status },
  );
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view");
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    return Response.json({ workspaceId, ...readCalibrationArchive(workspaceId) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = await requireRequestedWorkspace(request, user.id, "view", payload);
    await requireWorkspaceAccess(user.id, workspaceId, "view");
    const runSemantic = payload.semantic !== false;

    let verify: ((prompt: string) => Promise<string>) | undefined;
    let modelId: string | undefined;
    if (runSemantic) {
      const model = await pickWorkspaceTextModel(workspaceId);
      if (model) {
        modelId = model.id;
        verify = async (prompt: string) => {
          const result = await executeModel(
            model,
            {
              id: "evaluator_calibration",
              title: "验收器一致性校准",
              prompt,
              kind: "text",
              capabilityId: "system.evaluator-calibration",
              modelId: model.id,
            },
            [],
          );
          return result.output.text ?? result.result ?? "";
        };
      }
    }

    const report = await runEvaluatorCalibration({ verify, modelId });
    const archive = payload.save === false ? null : saveCalibrationReport(workspaceId, report);
    return Response.json({
      workspaceId,
      report,
      summary: formatCalibrationSummary(report),
      ...(archive ? { history: archive.history } : {}),
    });
  } catch (error) {
    return errorResponse(error);
  }
}