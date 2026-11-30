import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { before, mock, test } from "node:test";

const moduleUrl = (file: string) => pathToFileURL(resolve(process.cwd(), file)).href;
let actualActor = randomUUID(), calls = 0, parses = 0, authCalls = 0;
let received: unknown;
mock.module(moduleUrl("src/lib/auth/session.ts"), { namedExports: {
  resolveWorkspaceScopedSession: async (_request: Request, requirements: unknown) => {
    authCalls++; assert.deepEqual(requirements, { permission: "crm:write", capability: "settings:manage" });
    return { ok: true, session: { userId: actualActor } };
  },
} });
mock.module(moduleUrl("src/lib/db/website-sales-service-actor-repository.ts"), { namedExports: {
  parseServiceActorProvisionInput: (value: unknown) => { parses++; return value; },
  provisionWebsiteSalesServiceActor: async (session: { userId: string }, value: unknown) => {
    calls++; assert.equal(session.userId, actualActor); received = value;
    return { data: { id: randomUUID() }, replayed: false, commandId: randomUUID(), auditReference: randomUUID() };
  },
} });
let route: typeof import("../src/app/api/settings/access/service-actors/route");
before(async () => { route = await import("../src/app/api/settings/access/service-actors/route"); });
function body(operation: string) {
  return { operation, projectId: randomUUID(), email: "synthetic-service@example.invalid", name: "SYNTHETIC Sales service",
    authorityReference: "SYNTHETIC authority", idempotencyKey: randomUUID(), correlationId: randomUUID() };
}
function request(value: ReturnType<typeof body>, pin?: string) {
  const headers = new Headers({ "Content-Type": "application/json", "Idempotency-Key": value.idempotencyKey, "X-Correlation-Id": value.correlationId });
  if (pin !== undefined) headers.set("X-Novalure-Expected-Actor", pin);
  return new Request("https://crm.example.invalid/api/settings/access/service-actors", { method: "POST", headers, body: JSON.stringify(value) });
}
test("the matching optional actor pin preserves the original provision and reconcile payloads", async () => {
  for (const operation of ["provision", "reconcile"]) {
    const value = body(operation); calls = parses = authCalls = 0;
    const response = await route.POST(request(value, actualActor));
    assert.equal(response.status, 200); assert.equal(calls, 1); assert.equal(parses, 1); assert.equal(authCalls, 1);
    assert.deepEqual(received, value);
  }
});
test("a different valid Owner or an invalid present pin is rejected before parsing or business effects", async () => {
  const originalOwner = actualActor; actualActor = randomUUID();
  for (const operation of ["provision", "reconcile"]) for (const pin of [originalOwner, "", "not-a-uuid"]) {
    calls = parses = authCalls = 0; received = undefined;
    const response = await route.POST(request(body(operation), pin));
    assert.equal(response.status, 403); assert.equal((await response.json()).code, "EXPECTED_ACTOR_MISMATCH");
    assert.equal(authCalls, 1, "normal authentication/CSRF resolution is retained");
    assert.equal(parses, 0); assert.equal(calls, 0); assert.equal(received, undefined);
  }
});
test("callers without the additive header retain the existing seven-field contract and guard chain", async () => {
  for (const operation of ["provision", "reconcile"]) {
    const value = body(operation); calls = parses = authCalls = 0;
    const response = await route.POST(request(value));
    assert.equal(response.status, 200); assert.equal(calls, 1); assert.equal(authCalls, 1); assert.equal(parses, 1);
    assert.deepEqual(received, value); assert.equal((await response.json()).persisted, true);
  }
});
