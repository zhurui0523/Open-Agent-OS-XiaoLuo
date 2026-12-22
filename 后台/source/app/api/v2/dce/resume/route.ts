import { requireUser } from "../../../../lib/auth";
import { resumeAfterCapabilityGenerated } from "../../../../lib/dce";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const payload = (await request.json()) as {
      runId?: string;
      nodeId?: string;
      capabilityId?: string;
      modelId?: string;
      dispatch?: boolean;
    };
    if (!payload.runId || !payload.capabilityId) {
      return Response.json(
        { error: "runId 和 capabilityId 必填" },
        { status: 400 },
      );
    }
    const result = await resumeAfterCapabilityGenerated({
      runId: payload.runId,
      userId: user.id,
      nodeId: payload.nodeId,
      capabilityId: payload.capabilityId,
      modelId: payload.modelId,
      dispatch: payload.dispatch,
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "DCE 回填失败" },
      { status: 500 },
    );
  }
}
