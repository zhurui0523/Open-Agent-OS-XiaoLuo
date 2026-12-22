import { requireSystemAdmin } from "../../../../lib/auth";
import {
  ABAC_POLICY_CATALOG,
  evaluateAbac,
  type AbacAction,
  type AbacEnvironment,
  type AbacResource,
  type AbacSubject,
} from "../../../../lib/abac";

export async function GET(request: Request) {
  try {
    await requireSystemAdmin(request);
    return Response.json({
      policies: ABAC_POLICY_CATALOG,
      actions: ["read", "write", "manage", "execute", "export", "delete"],
      classifications: ["public", "internal", "confidential", "restricted"],
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "ABAC 策略读取失败" },
      { status: 500 },
    );
  }
}

interface Scenario {
  name?: string;
  subject: AbacSubject;
  resource: AbacResource;
  action: AbacAction;
  environment?: AbacEnvironment;
}

export async function POST(request: Request) {
  try {
    await requireSystemAdmin(request);
    const body = (await request.json().catch(() => ({}))) as {
      scenarios?: Scenario[];
      subject?: AbacSubject;
      resource?: AbacResource;
      action?: AbacAction;
      environment?: AbacEnvironment;
    };
    const scenarios =
      body.scenarios ??
      (body.subject && body.resource && body.action
        ? [
            {
              name: "single",
              subject: body.subject,
              resource: body.resource,
              action: body.action,
              environment: body.environment,
            },
          ]
        : []);
    if (!scenarios.length) {
      return Response.json({ error: "缺少 scenarios" }, { status: 400 });
    }
    return Response.json({
      decisions: scenarios.map((scenario) => ({
        name: scenario.name ?? "scenario",
        decision: evaluateAbac({
          subject: scenario.subject,
          resource: scenario.resource,
          action: scenario.action,
          environment: scenario.environment,
        }),
      })),
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(
      { error: error instanceof Error ? error.message : "ABAC 评估失败" },
      { status: 500 },
    );
  }
}
