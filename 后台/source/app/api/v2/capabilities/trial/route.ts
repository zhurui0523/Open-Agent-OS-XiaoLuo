import { requireUser } from "../../../../lib/auth";
import { requireRequestedWorkspace } from "../../../../lib/workspace-context";
import { requireWorkspaceAccess } from "../../../../lib/authorization";
import { pickWorkspaceTextModel } from "../../../../lib/text-model";
import { executeModel } from "../../../../lib/kernel-executors";
import {
  buildCapabilitySampleTask,
  formatCapabilityTrialSummary,
  runCapabilityTrial,
} from "../../../../lib/capability-trial";

function errorResponse(error: unknown, status = 500) {
  if (error instanceof Response) return error;
  return Response.json(
    { error: error instanceof Error ? error.message : "能力试跑失败" },
    { status },
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = await requireRequestedWorkspace(request, user.id, "edit", payload);
    await requireWorkspaceAccess(user.id, workspaceId, "edit");

    const kind = typeof payload.kind === "string" ? payload.kind.trim().slice(0, 40) : "skill";
    const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 120) : "";
    const instructions =
      typeof payload.instructions === "string" ? payload.instructions.trim().slice(0, 12000) : "";
    const rawTask = typeof payload.sampleTask === "string" ? payload.sampleTask.trim() : "";
    const sampleTask = rawTask
      ? rawTask.slice(0, 4000)
      : buildCapabilitySampleTask(
          typeof payload.goal === "string" && payload.goal.trim() ? payload.goal.trim() : name,
          typeof payload.brief === "string" ? payload.brief.trim() : "",
        );
    const acceptance = Array.isArray(payload.acceptance)
      ? payload.acceptance
          .map((item) => String(item ?? "").trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];
    const maxAttempts = Math.min(3, Math.max(1, Math.trunc(Number(payload.maxAttempts) || 2)));

    const model = await pickWorkspaceTextModel(workspaceId).catch(() => null);
    if (!model) {
      const trial = await runCapabilityTrial({
        instructions,
        sampleTask,
        acceptance,
        maxAttempts,
        solve: async () => {
          throw new Error("未找到可用的文本模型，无法真实试跑能力");
        },
      });
      return Response.json({
        workspaceId,
        kind,
        name,
        trial,
        summary: formatCapabilityTrialSummary(trial),
      });
    }

    const trial = await runCapabilityTrial({
      instructions,
      sampleTask,
      acceptance,
      maxAttempts,
      verifierModelId: model.id,
      solve: async (prompt) => {
        const result = await executeModel(
          model,
          {
            id: "capability_trial_solve",
            title: `试跑${kind}${name ? `：${name}` : ""}`,
            prompt,
            kind: "text",
            capabilityId: "system.capability-trial",
            modelId: model.id,
          },
          [],
        );
        return result.output.text ?? result.result ?? "";
      },
      verify: async (prompt) => {
        const result = await executeModel(
          model,
          {
            id: "capability_trial_verify",
            title: "独立验收能力试跑结果",
            prompt,
            kind: "text",
            capabilityId: "system.capability-trial-verifier",
            modelId: model.id,
          },
          [],
        );
        return result.output.text ?? result.result ?? "";
      },
    });

    return Response.json({
      workspaceId,
      kind,
      name,
      modelId: model.id,
      trial,
      summary: formatCapabilityTrialSummary(trial),
    });
  } catch (error) {
    return errorResponse(error);
  }
}