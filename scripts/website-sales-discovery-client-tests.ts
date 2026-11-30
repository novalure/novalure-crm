import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import * as client from "../src/lib/website-sales-discovery-client";
import { assertSalesWriteBarrier } from "../src/lib/website-sales-write-barrier";
import type { WebsiteSalesDiscoveryCandidate, WebsiteSalesDiscoveryRegister } from "../src/lib/website-sales-discovery";

const originalFetch = globalThis.fetch, originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const storage = new Map<string, string>();
const sessionStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://crm.example", href: "https://crm.example/" }, sessionStorage } });
after(() => { globalThis.fetch = originalFetch; if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window"); });
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
}
const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
function fixture() {
  const candidate: WebsiteSalesDiscoveryCandidate = { candidateId: randomUUID(), companyName: "SYNTHETIC Discovery Café", countryCode: "IE",
    locationLabel: "Dublin", address: "12 Synthetic Lane", domain: null, contacts: [], sourceReferences: [{
      sourceId: "synthetic-reviewed-source", sourceUrl: "https://business.example/about", contentDigest: "b".repeat(64),
      quote: "SYNTHETIC Discovery Café at 12 Synthetic Lane in Dublin.", observedAt: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 3600_000).toISOString(),
    }] };
  const decision: WebsiteSalesDiscoveryRegister["decision"] = { companyId: null, locationId: null, contactId: null, createCompany: true,
    createContact: false, reviewed: true, reason: "Reviewed synthetic public identity and source address." };
  return { workspaceId: randomUUID(), actorId: randomUUID(), projectId: randomUUID(), companyId: randomUUID(), locationId: randomUUID(), candidate, decision };
}
type Fixture = ReturnType<typeof fixture>;
function matching(f: Fixture) {
  const result = { contractVersion: "website-sales-discovery-v1", workspaceId: f.workspaceId, projectId: f.projectId, candidateDigest: hash(f.candidate),
    status: "NEW", reasons: ["NO_CANONICAL_COMPANY_MATCH"], companies: [], locations: [], contacts: [], existingLeads: [], identity: null, contactId: null, canContact: false };
  return { ...result, matchDigest: hash(result) };
}
function receipt(f: Fixture, body: Record<string, unknown>, reconcile = false) {
  return { contractVersion: "website-sales-discovery-v1", workspaceId: f.workspaceId, projectId: f.projectId, correlationId: body.correlationId,
    persisted: true, ...(reconcile ? { status: "COMMITTED" } : {}), commandId: randomUUID(), auditReference: randomUUID(), replayed: reconcile,
    data: { candidateDigest: hash(body.candidate), candidate: body.candidate, decision: body.decision, identity: { workspaceId: f.workspaceId,
      projectId: f.projectId, companyId: f.companyId, locationId: f.locationId }, locationVersion: 1, contactId: null, existingLeads: [], canContact: false } };
}
function transport(f: Fixture, action: (body: Record<string, unknown>, request: Request) => Promise<Response>) {
  let csrf = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "https://crm.example");
    if (url.pathname === "/api/auth/csrf") return Response.json({ csrfToken: "synthetic-csrf-" + ++csrf });
    assert.equal(url.origin, "https://crm.example"); assert.equal(url.pathname, "/api/crm/website-sales/discovery");
    assert.equal(url.searchParams.get("workspaceId"), f.workspaceId);
    const request = new Request(input, init);
    assert.match(request.headers.get("x-novalure-csrf-token") ?? "", /^synthetic-csrf-/);
    assert.equal(request.credentials, "same-origin"); assert.equal(request.redirect, "error");
    return action(await request.clone().json() as Record<string, unknown>, request);
  }) as typeof fetch;
}
const register = (f: Fixture) => client.registerDiscovery(f.workspaceId, f.actorId, f.projectId, f.candidate, matching(f).matchDigest, f.decision);

test("a reviewed source file is read locally and contacts or extra candidate fields are rejected", () => {
  const f = fixture(), file = { schema: "sales-public-discovery-preparation/v1", candidate: f.candidate, publicSource: { localOnly: true } };
  assert.deepEqual(client.parseDiscoveryPreparation(JSON.stringify(file)), f.candidate);
  assert.throws(() => client.parseDiscoveryPreparation(JSON.stringify({ ...file, candidate: { ...f.candidate, token: "not-allowed" } })));
  assert.throws(() => client.parseDiscoveryPreparation(JSON.stringify({ ...file, candidate: { ...f.candidate, contacts: [{
    name: "Person", email: "person@example.invalid", sourceReferenceId: "synthetic-reviewed-source",
  }] } })));
  assert.throws(() => client.parseDiscoveryPreparation(" ".repeat(65_537)));
  assert.throws(() => client.parseDiscoveryPreparation(JSON.stringify({ ...file, schema: "unknown" })));
});
test("match uses normal CSRF and checks the actual workspace, project and complete candidate digest", async () => {
  const f = fixture(); let calls = 0;
  transport(f, async body => { calls++; assert.equal(body.operation, "match"); assert.deepEqual(body.candidate, f.candidate); return Response.json(matching(f)); });
  const match = await client.matchDiscovery(f.workspaceId, f.actorId, f.projectId, f.candidate, new AbortController().signal);
  assert.equal(match.matchDigest, matching(f).matchDigest); assert.equal(calls, 1); assert.equal(storage.size, 0);
  transport(f, async () => Response.json({ ...matching(f), projectId: randomUUID() }));
  await assert.rejects(client.matchDiscovery(f.workspaceId, f.actorId, f.projectId, f.candidate, new AbortController().signal));
  transport(f, async () => Response.json({ ...matching(f), matchDigest: "a".repeat(64) }));
  await assert.rejects(client.matchDiscovery(f.workspaceId, f.actorId, f.projectId, f.candidate, new AbortController().signal));
});
test("registration validates a committed company/location receipt and never changes contact authority", async () => {
  const f = fixture();
  transport(f, async (body, request) => {
    assert.equal(request.headers.get("idempotency-key"), body.idempotencyKey);
    assert.equal(request.headers.get("x-correlation-id"), body.correlationId);
    assert.deepEqual(body.decision, f.decision); assert.equal(body.expectedMatchDigest, matching(f).matchDigest);
    return Response.json(receipt(f, body));
  });
  const saved = await register(f);
  assert.equal(saved.identity.companyId, f.companyId); assert.equal(saved.canContact, false);
  assert.equal(client.discoveryPending(f.workspaceId, f.actorId), null);
});
test("a lost committed reply survives reload and reconciles the original command, actor and digest", async () => {
  const f = fixture(); const sent: Record<string, unknown>[] = [];
  transport(f, async body => { sent.push(body); throw Error("synthetic lost committed response"); });
  await assert.rejects(register(f));
  const saved = client.discoveryPending(f.workspaceId, f.actorId)!;
  assert.equal(saved.state, "UNKNOWN"); assert.equal(saved.body, JSON.stringify(sent[0]));
  assert.equal(client.discoveryPending(f.workspaceId, randomUUID()), null);
  assert.equal(client.discoveryPending(randomUUID(), f.actorId), null);
  const fresh = await import(new URL("../src/lib/website-sales-discovery-client.ts", import.meta.url).href + "?fresh=" + randomUUID()) as typeof client;
  assert.notEqual(fresh.discoveryPending, client.discoveryPending);
  assert.equal(fresh.discoveryPending(f.workspaceId, f.actorId)?.body, saved.body);
  transport(f, async body => {
    assert.deepEqual({ ...body, operation: "register" }, sent[0]);
    return Response.json(receipt(f, body, true));
  });
  const result = await fresh.recoverDiscovery(f.workspaceId, f.actorId);
  assert.equal(result?.identity.locationId, f.locationId);
  assert.equal(fresh.discoveryPending(f.workspaceId, f.actorId), null);
});
test("NOT_FOUND keeps the original pending and allows only an explicit byte-identical original retry", async () => {
  const f = fixture(); let original = "";
  transport(f, async (_body, request) => { original = await request.clone().text(); throw Error("lost"); });
  await assert.rejects(register(f));
  await assert.rejects(client.recoverDiscovery(f.workspaceId, f.actorId, "retry"));
  transport(f, async body => Response.json({ contractVersion: "website-sales-discovery-v1", workspaceId: f.workspaceId,
    projectId: f.projectId, correlationId: body.correlationId, status: "NOT_FOUND", persisted: false }));
  assert.equal(await client.recoverDiscovery(f.workspaceId, f.actorId), null);
  assert.equal(client.discoveryPending(f.workspaceId, f.actorId)?.notFound, true);
  await assert.rejects(register(f));
  transport(f, async (body, request) => { assert.equal(await request.clone().text(), original); return Response.json(receipt(f, body)); });
  assert.equal((await client.recoverDiscovery(f.workspaceId, f.actorId, "retry"))?.identity.companyId, f.companyId);
  assert.equal(client.discoveryPending(f.workspaceId, f.actorId), null);
});
test("reconciliation denial and a malformed success cannot discard an earlier uncertain registration", async () => {
  const f = fixture(); transport(f, async () => { throw Error("lost"); }); await assert.rejects(register(f));
  const original = client.discoveryPending(f.workspaceId, f.actorId)!.body;
  transport(f, async () => new Response(null, { status: 403 }));
  await assert.rejects(client.recoverDiscovery(f.workspaceId, f.actorId));
  assert.equal(client.discoveryPending(f.workspaceId, f.actorId)?.body, original);
  transport(f, async body => { const value = receipt(f, body, true); value.data.identity.workspaceId = randomUUID(); return Response.json(value); });
  await assert.rejects(client.recoverDiscovery(f.workspaceId, f.actorId));
  assert.equal(client.discoveryPending(f.workspaceId, f.actorId)?.state, "UNKNOWN");
  for (const area of ["workflow", "studio", "lifecycle", "autonomy", "conversation", "enablement", "commerce", "advisory"] as const)
    assert.throws(() => assertSalesWriteBarrier(area, f.workspaceId, f.actorId), /RECONCILIATION_REQUIRED/);
});
test("first-request denial clears only that definitely rejected command; invalid acknowledgement remains blocked", async () => {
  const f = fixture(); transport(f, async () => new Response(null, { status: 409 }));
  await assert.rejects(register(f)); assert.equal(client.discoveryPending(f.workspaceId, f.actorId), null);
  transport(f, async body => { const value = receipt(f, body); value.data.canContact = true; return Response.json(value); });
  await assert.rejects(register(f)); assert.equal(client.discoveryPending(f.workspaceId, f.actorId)?.state, "UNKNOWN");
});
test("storage failure or another Sales area's pending action prevents dispatch before effects", async () => {
  const f = fixture(); let calls = 0; transport(f, async body => { calls++; return Response.json(receipt(f, body)); });
  storage.set("novalure.website-sales-commerce.pending.v1:" + f.actorId + ":" + f.workspaceId, "unconfirmed");
  await assert.rejects(register(f)); assert.equal(calls, 0);
  storage.delete("novalure.website-sales-commerce.pending.v1:" + f.actorId + ":" + f.workspaceId);
  const set = sessionStorage.setItem; sessionStorage.setItem = () => { throw Error("unavailable"); };
  try { await assert.rejects(register(f)); assert.equal(calls, 0); }
  finally { sessionStorage.setItem = set; }
});
test("damaged recovery is retained and an aborted or stale match never becomes a confirmed result", async () => {
  const f = fixture(), key = "novalure.website-sales-discovery.pending.v1:" + f.actorId + ":" + f.workspaceId;
  storage.set(key, "{damaged"); assert.equal(client.discoveryPending(f.workspaceId, f.actorId)?.recoveryError, true);
  let calls = 0; transport(f, async body => { calls++; return Response.json(receipt(f, body)); });
  await assert.rejects(register(f)); await assert.rejects(client.recoverDiscovery(f.workspaceId, f.actorId)); assert.equal(calls, 0);
  const other = fixture(), controller = new AbortController();
  transport(other, async () => { controller.abort(); return Response.json(matching(other)); });
  await assert.rejects(client.matchDiscovery(other.workspaceId, other.actorId, other.projectId, other.candidate, controller.signal));
});
