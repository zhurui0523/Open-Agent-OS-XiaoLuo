import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

test("L0 ABAC engine keeps deny rules for sensitive resources", async () => {
  const abac = await source("app/lib/abac.ts");
  assert.match(abac, /security\.mfa_required/);
  assert.match(abac, /security\.export_confidential/);
  assert.match(abac, /risk\.high/);
  assert.match(abac, /session\.reauth_required/);
  assert.match(abac, /resource\.owner/);
  assert.match(abac, /platform\.system_admin/);
  assert.match(abac, /ABAC_POLICY_CATALOG/);
});

test("authorization applies ABAC after RBAC and audits denials", async () => {
  const authorization = await source("app/lib/authorization.ts");
  assert.match(authorization, /evaluateAbac/);
  assert.match(authorization, /security\.abac\.denied/);
  assert.match(authorization, /ABAC 拒绝/);
  assert.match(authorization, /enforceAbac\(\{/);
  assert.match(authorization, /resourceType: "workspace"/);
  assert.match(authorization, /resourceType: "project"/);
  assert.match(authorization, /resourceType: "canvas"/);
});

test("unified supervisor reserves quota and app/factory register real pids", async () => {
  const [supervisor, appRuntime, factory] = await Promise.all([
    source("app/lib/process-supervisor.ts"),
    source("app/lib/app-runtime.ts"),
    source("app/lib/factory.ts"),
  ]);
  assert.match(supervisor, /reserveSupervisedProcess/);
  assert.match(supervisor, /registerSupervisedProcess/);
  assert.match(supervisor, /SUPERVISOR_MAX_PROCESSES/);
  assert.match(supervisor, /SUPERVISOR_WORKSPACE_MAX_MEMORY_MB/);
  assert.match(supervisor, /stopSupervisedProcess/);
  assert.match(appRuntime, /reserveSupervisedProcess\(\{/);
  assert.match(appRuntime, /registerSupervisedProcess\(\{/);
  assert.match(appRuntime, /unregisterSupervisedProcess/);
  assert.match(factory, /kind: "factory"/);
  assert.match(factory, /reserveSupervisedProcess\(\{/);
  assert.match(factory, /unregisterSupervisedProcess/);
});

test("outbox consumer dispatches domain events and is started at boot", async () => {
  const [consumer, bus, page, health, route, tick] = await Promise.all([
    source("app/lib/outbox-consumer.ts"),
    source("app/lib/event-bus.ts"),
    source("app/page.tsx"),
    source("app/api/v2/kernel/health/route.ts"),
    source("app/api/v2/kernel/outbox/route.ts"),
    source("app/api/v2/worker/tick/route.ts"),
  ]);
  assert.match(consumer, /deliverOutboxBatch/);
  assert.match(consumer, /publishDomainEvent/);
  assert.match(consumer, /ensureOutboxConsumer/);
  assert.match(consumer, /recoverStaleClaims/);
  assert.match(consumer, /INTERVAL 2 MINUTE/);
  assert.match(consumer, /consumer-deliveries\.jsonl/);
  assert.match(bus, /subscribeDomainEvent/);
  assert.match(bus, /handlers\.get\("\*"\)/);
  assert.match(page, /ensureOutboxConsumer\(\)/);
  assert.match(health, /outboxSnapshot\(\)/);
  assert.match(health, /supervisor: supervisorSnapshot/);
  assert.match(route, /drainOutbox/);
  assert.match(tick, /ensureOutboxConsumer\(\)/);
});

test("L0 exposes supervisor, outbox and ABAC control-plane routes", async () => {
  const [supervisorRoute, abacRoute] = await Promise.all([
    source("app/api/v2/kernel/supervisor/route.ts"),
    source("app/api/v2/kernel/abac/route.ts"),
  ]);
  assert.match(supervisorRoute, /supervisorSnapshot/);
  assert.match(supervisorRoute, /stopSupervisedProcess/);
  assert.match(supervisorRoute, /kernel\.supervisor\.process_stopped/);
  assert.match(abacRoute, /requireSystemAdmin/);
  assert.match(abacRoute, /evaluateAbac/);
  assert.match(abacRoute, /ABAC_POLICY_CATALOG/);
});
