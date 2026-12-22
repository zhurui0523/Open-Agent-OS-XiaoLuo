import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

test("intent plan generation routes agents and provisions missing capabilities", async () => {
  const [route, routing] = await Promise.all([
    source("app/api/v2/intent/messages/route.ts"),
    source("app/lib/plan-routing.ts"),
  ]);
  assert.match(route, /attachPlanRouting/);
  assert.match(route, /plan\.routing/);
  assert.match(routing, /routeAgent/);
  assert.match(routing, /requireSignal: true/);
  assert.match(routing, /generateAgent/);
  assert.match(routing, /generateSkill/);
  assert.match(routing, /lifecycle: "ephemeral"/);
  assert.match(routing, /accessScope: "personal"/);
});

test("router requires a real signal when used by the task entry", async () => {
  const router = await source("app/lib/agent-router.ts");
  assert.match(router, /requireSignal/);
  assert.match(router, /no-intent-signal/);
  assert.match(router, /capabilityTitle/);
  assert.match(router, /agent\.name\.match/);
  assert.match(router, /capability\.title\.match/);
  assert.match(router, /phraseSignal/);
  assert.match(router, /intentText\.includes\(normalized\)/);
});

test("plan routing can reuse a DCE-selected capability after router misses", async () => {
  const [routing, dce] = await Promise.all([
    source("app/lib/plan-routing.ts"),
    source("app/lib/dce.ts"),
  ]);
  assert.match(routing, /analysis\.decision === "reuse"/);
  assert.match(routing, /reuse\.capabilityId/);
  assert.match(routing, /reuse\.score >= 8/);
  assert.match(dce, /capabilityTitle: manifest\.capabilities\[0\]\?\.title/);
});

test("plan routing falls back to a personal skill when no existing capability fits", async () => {
  const routing = await source("app/lib/plan-routing.ts");
  assert.match(routing, /dce\.fallback/);
  assert.match(routing, /dce\.fallback-skill/);
  assert.match(routing, /accessScope: "personal"/);
});

test("generic task words cannot create a routing or DCE match by themselves", async () => {
  const [router, dce] = await Promise.all([
    source("app/lib/agent-router.ts"),
    source("app/lib/dce.ts"),
  ]);
  assert.match(router, /SIGNAL_STOP_WORDS/);
  assert.match(router, /"检查"/);
  assert.match(dce, /"标准"/);
  assert.match(dce, /"变更"/);
});

test("canvas plan keeps routed capability id and routing evidence", async () => {
  const hook = await source("app/hooks/use-intent-os.ts");
  assert.match(hook, /item\.id === task\.capabilityId/);
  assert.match(hook, /item\.category === "Agent"/);
  assert.match(hook, /routingDecision/);
  assert.match(hook, /agentPackageId: task\.agentPackageId/);
  assert.match(hook, /status: "draft"/);
});

test("intent console renders a confirmable plan with routing evidence", async () => {
  const [consoleUi, css] = await Promise.all([
    source("app/components/intent-console.tsx"),
    source("app/globals.css"),
  ]);
  assert.match(consoleUi, /plan-confirm-card/);
  assert.match(consoleUi, /确认并写入画布/);
  assert.match(consoleUi, /onConfirmPlan/);
  assert.match(consoleUi, /task\.routing\?\.status/);
  assert.match(css, /\.plan-confirm-card/);
});

test("generated skill exposes a real database capability id", async () => {
  const dce = await source("app/lib/dce.ts");
  assert.match(dce, /const capabilityId = crypto\.randomUUID\(\)/);
  assert.match(dce, /id: capabilityId/);
  assert.match(dce, /capabilityId,/);
  assert.match(dce, /capabilityKey,/);
});
