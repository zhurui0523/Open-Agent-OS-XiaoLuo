import { requireUser } from "../../../../../lib/auth";
import {
  resumeFromCheckpoint,
  type CheckpointNodeOverride,
} from "../../../../../lib/kernel-checkpoint";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      runId?: string;
      overrides?: CheckpointNodeOverride[];
      dispatch?: boolean;
    };
    if (!payload.runId) {
      return Response.json({ error: "runId 必填" }, { status: 400 });
    }
    const result = await resumeFromCheckpoint({
      runId: payload.runId,
      userId: user.id,
      overrides: payload.overrides,
      dispatch: payload.dispatch,
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "检查点恢复失败",
      },
      { status: 500 },
    );
  }
}
