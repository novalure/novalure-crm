import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebsiteSalesServiceActorPanel } from "../src/components/website-sales-service-actor-panel";
import type { Project } from "../src/lib/crm-types";
import { NOVALURE_GROWTH_WORKSPACE_ID } from "../src/lib/product-model";
import * as client from "../src/lib/website-sales-service-actor-client";
import * as projectWrite from "../src/lib/website-sales-service-project-write-client";
import type { ServiceActorFields, ServiceActorScope } from "../src/lib/website-sales-service-actor-client";

const origin = "https://crm.example.invalid";
const endpoint = "/api/settings/access/service-actors";
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const storage = new Map<string, string>();
const sessionStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
};
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  location: { origin, href: origin + "/" }, sessionStorage,
} });
beforeEach(() => storage.clear());
after(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function fixture() {
  const workspaceId = NOVALURE_GROWTH_WORKSPACE_ID, actorId = randomUUID(), projectId = randomUUID();
  const scope: ServiceActorScope = { workspaceId, actorId, sessionWorkspaceId: workspaceId,
    sessionRole: "owner", operatingModel: "novalure_internal", canManage: true, contextProjectId: projectId };
  const fields: ServiceActorFields = { projectId, email: `synthetic-service-${randomUUID()}@example.invalid`,
    name: "SYNTHETIC noninteractive Sales service", authorityReference: "SYNTHETIC client acceptance authority" };
  return { scope, fields, serviceId: randomUUID(), authIdentityId: randomUUID(), commandId: randomUUID(), auditReference: randomUUID() };
}
type Fixture = ReturnType<typeof fixture>;
type Body = Record<string, unknown>;
function currentSession(f: Fixture) {
  return { authenticated: true, source: "cookie", user: { id: f.scope.actorId, role: "owner",
    permissions: ["crm:read", "crm:write"], productPermissions: ["novalure:internal", "settings:manage"],
    name: "SYNTHETIC personal owner", email: "synthetic-owner@example.invalid" },
    workspace: { id: f.scope.workspaceId, operatingModel: "novalure_internal" } };
}
function serverReceipt(f: Fixture, reconcile = false) {
  return { persisted: true, replayed: reconcile, ...(reconcile ? { status: "COMMITTED" } : {}),
    commandId: String(f.commandId), auditReference: String(f.auditReference),
    data: { id: f.serviceId, authIdentityId: f.authIdentityId, workspaceId: f.scope.workspaceId, projectId: f.fields.projectId,
      identityPurpose: "website_sales_service", credentialState: "disabled", canRead: true,
      canEditDeals: false, canMoveDeals: false, canCloseDeals: false, canReopenDeals: false,
      workloadRegistered: false, grantRegistered: false } };
}
function transport(f: Fixture, action: (body: Body, request: Request) => Promise<Response>,
  session: () => Promise<Response> | Response = () => Response.json(currentSession(f)),
  onCsrf?: () => void) {
  const posts: Body[] = [], events: string[] = [];
  let sessionReads = 0, csrfReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), origin);
    const request = input instanceof Request ? new Request(input, init) : new Request(url, init);
    assert.equal(url.origin, origin, "all session, CSRF and command requests stay on the current origin");
    if (url.pathname === "/api/auth/session") {
      assert.equal(request.method, "GET"); assert.equal(request.credentials, "same-origin");
      events.push("session"); sessionReads++;
      return session();
    }
    if (url.pathname === "/api/auth/csrf") {
      assert.equal(request.method, "GET"); assert.equal(request.credentials, "same-origin");
      assert.equal(url.searchParams.get("method"), "POST"); assert.equal(url.searchParams.get("path"), endpoint);
      events.push("csrf");
      onCsrf?.();
      return Response.json({ csrfToken: "synthetic-service-csrf-" + ++csrfReads });
    }
    assert.equal(url.pathname, endpoint); assert.equal(url.searchParams.get("workspaceId"), f.scope.workspaceId);
    assert.equal(request.method, "POST"); assert.equal(request.credentials, "same-origin"); assert.equal(request.redirect, "error");
    assert.ok(sessionReads > posts.length, "a fresh normal session read precedes every command POST");
    assert.match(request.headers.get("x-novalure-csrf-token") ?? "", /^synthetic-service-csrf-\d+$/u);
    const body = await request.clone().json() as Body;
    assert.deepEqual(Object.keys(body).sort(), ["operation", "projectId", "email", "name", "authorityReference", "idempotencyKey", "correlationId"].sort());
    assert.match(String(body.idempotencyKey), uuidV4); assert.match(String(body.correlationId), uuidV4);
    assert.equal(request.headers.get("idempotency-key"), body.idempotencyKey);
    assert.equal(request.headers.get("x-correlation-id"), body.correlationId);
    assert.equal(request.headers.get("x-novalure-expected-actor"), f.scope.actorId);
    events.push("post"); posts.push(body);
    return action(body, request);
  }) as typeof fetch;
  return { posts, events, sessionReads: () => sessionReads, csrfReads: () => csrfReads };
}
const provision = (f: Fixture, signal = new AbortController().signal) => client.provisionSalesServiceActor(f.scope, f.fields, signal);
const reconcile = (f: Fixture, signal = new AbortController().signal) => client.reconcileSalesServiceActor(f.scope, signal);
const storedOriginal = () => {
  assert.equal(storage.size, 1, "one original command is retained, without auxiliary auth storage");
  return [...storage.entries()][0]!;
};
async function uncertain(f: Fixture) {
  const t = transport(f, async () => { throw Error("SYNTHETIC lost committed reply"); });
  await assert.rejects(provision(f));
  assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  return t.posts[0]!;
}

test("only a same-workspace personal internal owner with management authority is locally eligible", () => {
  const f = fixture(); assert.equal(client.eligibleServiceActorScope(f.scope), true);
  assert.equal(client.eligibleServiceActorScope({ ...f.scope, contextProjectId: null }), true, "the owner can explicitly choose an existing project");
  for (const change of [
    { sessionRole: "admin" }, { sessionRole: "platform_admin" }, { sessionRole: "agent" },
    { workspaceId: randomUUID() },
    { sessionWorkspaceId: randomUUID() }, { operatingModel: "managed_by_novalure" },
    { canManage: false },
  ]) assert.equal(client.eligibleServiceActorScope({ ...f.scope, ...change }), false);
});

test("provisioning uses exactly two UUIDv4 values, the original seven fields and the normal session/CSRF path", async () => {
  const f = fixture(), uuids = [randomUUID(), randomUUID()];
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  let generated = 0;
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: () => {
    assert.ok(generated < 2, "one command may not allocate another metadata pair");
    return uuids[generated++];
  } });
  try {
    const t = transport(f, async body => {
      assert.deepEqual(body, { operation: "provision", ...f.fields, idempotencyKey: uuids[0], correlationId: uuids[1] });
      const serialized = storedOriginal()[1];
      for (const value of [...Object.values(f.fields), ...uuids]) assert.ok(serialized.includes(value));
      return Response.json(serverReceipt(f));
    });
    const saved = await provision(f);
    assert.deepEqual(saved, { id: f.serviceId, workspaceId: f.scope.workspaceId, projectId: f.fields.projectId,
      commandId: f.commandId, auditReference: f.auditReference, replayed: false });
    assert.equal(generated, 2); assert.deepEqual(t.events, ["session", "csrf", "post"]);
    assert.equal(client.getServiceActorPending(f.scope), null); assert.equal(storage.size, 0);
  } finally {
    if (descriptor) Object.defineProperty(globalThis.crypto, "randomUUID", descriptor);
    else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
  }
});

test("an in-flight command blocks another creation and exposes no second POST", async () => {
  const f = fixture();
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const t = transport(f, async () => { entered(); await waiting; return Response.json(serverReceipt(f)); });
  const first = provision(f); await started;
  assert.equal(client.getServiceActorPending(f.scope)?.state, "IN_FLIGHT");
  await assert.rejects(provision(f)); assert.equal(t.posts.length, 1);
  release(); await first;
});

test("fresh session owner, actor, workspace, capabilities and cookie source are revalidated before dispatch", async () => {
  const changes = [
    (s: ReturnType<typeof currentSession>) => { s.user.role = "admin"; },
    (s: ReturnType<typeof currentSession>) => { s.user.role = "platform_admin"; },
    (s: ReturnType<typeof currentSession>) => { s.user.id = randomUUID(); },
    (s: ReturnType<typeof currentSession>) => { s.workspace.id = randomUUID(); },
    (s: ReturnType<typeof currentSession>) => { s.workspace.operatingModel = "managed_by_novalure"; },
    (s: ReturnType<typeof currentSession>) => { s.user.permissions = ["crm:read"]; },
    (s: ReturnType<typeof currentSession>) => { s.user.productPermissions = ["novalure:internal"]; },
    (s: ReturnType<typeof currentSession>) => { s.source = "headers"; },
    (s: ReturnType<typeof currentSession>) => { s.authenticated = false; },
  ];
  for (const change of changes) {
    const f = fixture(), session = currentSession(f); change(session);
    const t = transport(f, async () => { throw Error("a stale owner must not POST"); }, () => Response.json(session));
    await assert.rejects(provision(f)); assert.equal(t.posts.length, 0);
  }
  const f = fixture(), t = transport(f, async () => { throw Error("no POST after 401"); }, () => new Response(null, { status: 401 }));
  await assert.rejects(provision(f)); assert.equal(t.posts.length, 0);
});

test("a lost reply survives module reload and reconciliation sends only the exact original payload", async () => {
  const f = fixture(), original = await uncertain(f), serialized = storedOriginal()[1];
  await assert.rejects(provision(f)); assert.equal(storedOriginal()[1], serialized);
  const fresh = await import(new URL("../src/lib/website-sales-service-actor-client.ts", import.meta.url).href + "?fresh=" + randomUUID()) as typeof client;
  assert.equal(fresh.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  const t = transport(f, async body => {
    assert.deepEqual({ ...body, operation: "provision" }, original);
    return Response.json(serverReceipt(f, true));
  });
  const saved = await fresh.reconcileSalesServiceActor(f.scope, new AbortController().signal);
  assert.equal(saved?.id, f.serviceId); assert.equal(saved?.replayed, true);
  assert.equal(t.posts.length, 1); assert.equal(fresh.getServiceActorPending(f.scope), null); assert.equal(storage.size, 0);
});

test("NOT_FOUND never permits automatic retry or a new metadata pair", async () => {
  const f = fixture(), original = await uncertain(f), serialized = storedOriginal()[1];
  const t = transport(f, async body => {
    assert.deepEqual({ ...body, operation: "provision" }, original);
    return Response.json({ status: "NOT_FOUND", persisted: false });
  });
  assert.equal(await reconcile(f), null);
  assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN"); assert.equal(storedOriginal()[1], serialized);
  await assert.rejects(provision(f)); assert.equal(t.posts.length, 1);
});

test("denied reconciliation retains the original, including after live owner demotion", async () => {
  const f = fixture(), original = await uncertain(f), serialized = storedOriginal()[1];
  const denied = transport(f, async body => {
    assert.deepEqual({ ...body, operation: "provision" }, original);
    return new Response(null, { status: 403 });
  });
  await assert.rejects(reconcile(f)); assert.equal(denied.posts.length, 1);
  assert.equal(storedOriginal()[1], serialized); assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  const session = currentSession(f); session.user.role = "admin";
  const demoted = transport(f, async () => { throw Error("demoted owner must not reconcile"); }, () => Response.json(session));
  await assert.rejects(reconcile(f)); assert.equal(demoted.posts.length, 0); assert.equal(storedOriginal()[1], serialized);
});

test("an Owner A to Owner B cookie change during CSRF never changes the expected actor or authorizes business DML", async () => {
  const f = fixture(), ownerBId = randomUUID();
  let cookieOwner = currentSession(f), businessDml = 0;
  const sentPins: (string | null)[] = [];
  const switchCookie = () => { cookieOwner = { ...currentSession(f), user: { ...currentSession(f).user, id: ownerBId } }; };
  const route = async (_body: Body, request: Request) => {
    const expectedActor = request.headers.get("x-novalure-expected-actor"); sentPins.push(expectedActor);
    assert.equal(cookieOwner.authenticated, true); assert.equal(cookieOwner.source, "cookie");
    assert.equal(cookieOwner.user.role, "owner"); assert.equal(cookieOwner.user.id, ownerBId);
    if (expectedActor !== cookieOwner.user.id) return new Response(null, { status: 403 });
    businessDml++;
    return Response.json(serverReceipt(f));
  };
  const provisionTransport = transport(f, route, () => Response.json(cookieOwner), switchCookie);
  await assert.rejects(provision(f));
  assert.equal(provisionTransport.posts.length, 1); assert.equal(businessDml, 0);
  assert.deepEqual(sentPins, [f.scope.actorId]); assert.notEqual(sentPins[0], ownerBId);

  const pending = fixture(), original = await uncertain(pending), serialized = storedOriginal()[1];
  cookieOwner = currentSession(pending);
  const reconcilePins: (string | null)[] = [];
  const reconcileTransport = transport(pending, async (body, request) => {
    assert.equal(body.operation, "reconcile"); assert.deepEqual({ ...body, operation: "provision" }, original);
    const expectedActor = request.headers.get("x-novalure-expected-actor"); reconcilePins.push(expectedActor);
    assert.equal(cookieOwner.user.id, ownerBId); assert.equal(cookieOwner.user.role, "owner");
    if (expectedActor !== cookieOwner.user.id) return new Response(null, { status: 403 });
    businessDml++;
    return Response.json(serverReceipt(pending, true));
  }, () => Response.json(cookieOwner), () => {
    cookieOwner = { ...currentSession(pending), user: { ...currentSession(pending).user, id: ownerBId } };
  });
  await assert.rejects(reconcile(pending));
  assert.equal(reconcileTransport.posts.length, 1); assert.equal(businessDml, 0);
  assert.deepEqual(reconcilePins, [pending.scope.actorId]); assert.notEqual(reconcilePins[0], ownerBId);
  assert.equal(client.getServiceActorPending(pending.scope)?.state, "UNKNOWN");
  assert.equal(storedOriginal()[1], serialized);
});

test("malformed or foreign success receipts remain uncertain rather than clearing recovery", async () => {
  const variants = [
    (r: ReturnType<typeof serverReceipt>) => { r.data.workspaceId = randomUUID(); },
    (r: ReturnType<typeof serverReceipt>) => { r.data.projectId = randomUUID(); },
    (r: ReturnType<typeof serverReceipt>) => { r.data.identityPurpose = "human"; },
    (r: ReturnType<typeof serverReceipt>) => { r.data.credentialState = "active"; },
    (r: ReturnType<typeof serverReceipt>) => { r.data.canRead = false; },
    (r: ReturnType<typeof serverReceipt>) => { r.data.canEditDeals = true; },
    (r: ReturnType<typeof serverReceipt>) => { r.data.workloadRegistered = true; },
    (r: ReturnType<typeof serverReceipt>) => { r.data.grantRegistered = true; },
    (r: ReturnType<typeof serverReceipt>) => { r.commandId = "not-a-uuid"; },
    (r: ReturnType<typeof serverReceipt>) => { r.auditReference = "not-a-uuid"; },
  ];
  for (const change of variants) {
    const f = fixture(), value = serverReceipt(f); change(value);
    transport(f, async () => Response.json(value));
    await assert.rejects(provision(f)); assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  }
  const f = fixture(); transport(f, async () => new Response("{broken", { headers: { "content-type": "application/json" } }));
  await assert.rejects(provision(f)); assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
});

test("a malformed committed reconciliation cannot discard its original command", async () => {
  const f = fixture(), original = await uncertain(f), serialized = storedOriginal()[1];
  transport(f, async body => {
    assert.deepEqual({ ...body, operation: "provision" }, original);
    const value = serverReceipt(f, true); value.data.workspaceId = randomUUID();
    return Response.json(value);
  });
  await assert.rejects(reconcile(f)); assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  assert.equal(storedOriginal()[1], serialized);
});

test("damaged persistent recovery is INVALID and is never overwritten or dispatched", async () => {
  const f = fixture(); await uncertain(f);
  const [key] = storedOriginal(); storage.set(key, "{damaged");
  const fresh = await import(new URL("../src/lib/website-sales-service-actor-client.ts", import.meta.url).href + "?damaged=" + randomUUID()) as typeof client;
  assert.equal(fresh.getServiceActorPending(f.scope)?.state, "INVALID");
  const t = transport(f, async () => { throw Error("damaged recovery may not dispatch"); });
  await assert.rejects(fresh.provisionSalesServiceActor(f.scope, f.fields, new AbortController().signal));
  await assert.rejects(fresh.reconcileSalesServiceActor(f.scope, new AbortController().signal));
  assert.equal(t.posts.length, 0); assert.equal(storage.get(key), "{damaged");
});

test("unavailable persistent storage stops before a provisioning POST", async () => {
  for (const method of ["getItem", "setItem"] as const) {
    const f = fixture(), originalGet = sessionStorage.getItem, originalSet = sessionStorage.setItem;
    const t = transport(f, async () => { throw Error("no POST without a durable original"); });
    if (method === "getItem") sessionStorage.getItem = () => { throw Error("SYNTHETIC storage unavailable"); };
    else sessionStorage.setItem = () => { throw Error("SYNTHETIC storage unavailable"); };
    try { await assert.rejects(provision(f)); assert.equal(t.posts.length, 0); }
    finally { sessionStorage.getItem = originalGet; sessionStorage.setItem = originalSet; }
  }
});

test("project-context changes block continuation and returning to the original scope allows only reconcile", async () => {
  const f = fixture(), original = await uncertain(f), serialized = storedOriginal()[1];
  const changed: ServiceActorScope = { ...f.scope, contextProjectId: randomUUID() };
  assert.equal(client.getServiceActorPending(changed)?.state, "SCOPE_CHANGED");
  const blocked = transport(f, async () => { throw Error("no POST in a different project context"); });
  await assert.rejects(client.provisionSalesServiceActor(changed, { ...f.fields, projectId: changed.contextProjectId! }, new AbortController().signal));
  await assert.rejects(client.reconcileSalesServiceActor(changed, new AbortController().signal));
  assert.equal(blocked.posts.length, 0); assert.equal(storedOriginal()[1], serialized);
  assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
  await assert.rejects(provision(f));
  const recovered = transport(f, async body => {
    assert.deepEqual({ ...body, operation: "provision" }, original);
    return Response.json(serverReceipt(f, true));
  });
  assert.equal((await reconcile(f))?.id, f.serviceId); assert.equal(recovered.posts.length, 1);
});

test("a foreign workspace and aborts before or during session refresh never dispatch a command", async () => {
  const f = fixture(); let t = transport(f, async () => { throw Error("foreign workspace may not POST"); });
  await assert.rejects(client.provisionSalesServiceActor({ ...f.scope, sessionWorkspaceId: randomUUID() }, f.fields, new AbortController().signal));
  assert.equal(t.posts.length, 0);
  const alreadyAborted = new AbortController(); alreadyAborted.abort();
  t = transport(f, async () => { throw Error("aborted command may not POST"); });
  await assert.rejects(provision(f, alreadyAborted.signal)); assert.equal(t.posts.length, 0);
  const other = fixture(), duringSession = new AbortController();
  t = transport(other, async () => { throw Error("scope transition may not POST"); }, () => {
    duringSession.abort(); return Response.json(currentSession(other));
  });
  await assert.rejects(provision(other, duringSession.signal)); assert.equal(t.posts.length, 0);
});

test("persistent command data excludes normal session and CSRF authentication values", async () => {
  const f = fixture(), session = { ...currentSession(f), password: "SYNTHETIC_PASSWORD_DO_NOT_PERSIST",
    cookie: "SYNTHETIC_COOKIE_DO_NOT_PERSIST", accessToken: "SYNTHETIC_ACCESS_TOKEN_DO_NOT_PERSIST",
    authSessionId: "SYNTHETIC_SESSION_ID_DO_NOT_PERSIST" };
  transport(f, async () => { throw Error("SYNTHETIC lost reply"); }, () => Response.json(session));
  await assert.rejects(provision(f));
  const serialized = storedOriginal()[1];
  for (const value of [session.password, session.cookie, session.accessToken, session.authSessionId,
    session.user.email, "synthetic-service-csrf-"]) assert.equal(serialized.includes(value), false);
  assert.equal(client.getServiceActorPending(f.scope)?.state, "UNKNOWN");
});

function project(f: Fixture): Project {
  return { id: f.fields.projectId, workspaceId: f.scope.workspaceId, name: "SYNTHETIC internal Web Design",
    division: "WEB_DESIGN", type: "Service", status: "Aktiv", leads: 0, revenue: "—", defaultPipelineId: "" };
}
function panel(f: Fixture, scope: ServiceActorScope = f.scope, projects: Project[] = [project(f)]) {
  return renderToStaticMarkup(createElement(WebsiteSalesServiceActorPanel, { ...scope, projects, language: "de" }));
}

test("the owner form exposes exactly four labelled controls and only same-workspace Web Design projects", () => {
  const f = fixture(), ownProject = project(f);
  const html = panel(f, f.scope, [ownProject,
    { ...ownProject, id: randomUUID(), workspaceId: randomUUID(), name: "SYNTHETIC foreign project" },
    { ...ownProject, id: randomUUID(), division: "REAL_ESTATE_GROWTH", name: "SYNTHETIC wrong division" }]);
  const creationForm = html.match(/<form\b[\s\S]*?<\/form>/u)?.[0]; assert.ok(creationForm);
  const labels = [...creationForm.matchAll(/<label\b[^>]*\bfor="([^"]+)"/gu)];
  assert.equal(labels.length, 4); assert.equal(new Set(labels.map(match => match[1])).size, 4);
  assert.equal((creationForm.match(/<(?:input|select)\b/gu) ?? []).length, 4);
  for (const label of labels) assert.ok(html.includes('id="' + label[1] + '"'));
  for (const text of ["Projekt", "Neue Dienstadresse", "Anzeigename", "Autoritätsreferenz", ownProject.name]) assert.ok(html.includes(text));
  assert.equal(html.includes("SYNTHETIC foreign project"), false); assert.equal(html.includes("SYNTHETIC wrong division"), false);
  assert.equal(html.includes('type="password"'), false); assert.equal(html.includes('value="' + f.fields.email + '"'), false);
  assert.match(html, /type="email"/u); assert.match(html, /Dienstkonto anlegen/u);
  const allProjects = panel(f, { ...f.scope, contextProjectId: null });
  assert.match(allProjects, /<option value="" selected="">Vorhandenes Projekt wählen<\/option>/u);
  assert.match(allProjects, /Dienstkonto anlegen/u);
});

test("admin, platform admin, cross-workspace and non-internal scopes render no provisioning UI", () => {
  const f = fixture();
  for (const scope of [
    { ...f.scope, sessionRole: "admin" }, { ...f.scope, sessionRole: "platform_admin" },
    { ...f.scope, sessionWorkspaceId: randomUUID() }, { ...f.scope, workspaceId: randomUUID() },
    { ...f.scope, operatingModel: "managed_by_novalure" }, { ...f.scope, canManage: false },
  ]) assert.equal(panel(f, scope), "");
});

test("an uncertain form disables provisioning and a changed project context disables reconciliation", async () => {
  const f = fixture(); await uncertain(f);
  const unknown = panel(f);
  assert.match(unknown, /<fieldset\b[^>]*\bdisabled(?:=""|\s|>)/u);
  assert.equal(unknown.includes("Dienstkonto anlegen"), false);
  assert.match(unknown, /Ursprünglichen Vorgang abgleichen/u);
  assert.equal(/<button\b[^>]*\sdisabled(?:=""|\s|>)[^>]*>Ursprünglichen Vorgang abgleichen/u.test(unknown), false);
  const changed = panel(f, { ...f.scope, contextProjectId: randomUUID() });
  assert.match(changed, /role="alert"/u);
  assert.match(changed, /<button\b[^>]*\sdisabled(?:=""|\s|>)[^>]*>Ursprünglichen Vorgang abgleichen/u);
  assert.equal(changed.includes("Dienstkonto anlegen"), false);
});

function permissionFixture() {
  const f = fixture();
  const snapshot = { permissionId: randomUUID(), workspaceId: f.scope.workspaceId, projectId: f.fields.projectId, serviceActorId: f.serviceId,
    identityPurpose: "website_sales_service", credentialState: "disabled", memberStatus: "active", serviceAuthorityReference: "SYNTHETIC original service authority",
    version: 0, authorityReference: null as string | null, canRead: true, canEditDeals: false, canMoveDeals: false, canCloseDeals: false, canReopenDeals: false };
  const fields: projectWrite.ServiceProjectWriteFields = { projectId: snapshot.projectId, serviceActorId: snapshot.serviceActorId,
    permissionId: snapshot.permissionId, serviceAuthorityReference: snapshot.serviceAuthorityReference, expectedPermissionVersion: 0,
    canEditDeals: true, authorityReference: "SYNTHETIC explicit project write authority" };
  return { ...f, snapshot, writeFields: fields };
}
function permissionTransport(f: ReturnType<typeof permissionFixture>, action: (body: Body) => Response | Promise<Response>) {
  const posts: Body[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), origin);
    const request = input instanceof Request ? new Request(input, init) : new Request(url, init);
    assert.equal(url.origin, origin); assert.equal(request.credentials, "same-origin");
    if (url.pathname === "/api/auth/session") return Response.json(currentSession(f));
    if (url.pathname === "/api/auth/csrf") {
      assert.equal(url.searchParams.get("path"), endpoint + "/project-permission"); assert.equal(url.searchParams.get("method"), "POST");
      return Response.json({ csrfToken: "synthetic-service-project-csrf" });
    }
    assert.equal(url.pathname, endpoint + "/project-permission"); assert.equal(url.searchParams.get("workspaceId"), f.scope.workspaceId);
    assert.equal(request.headers.get("x-novalure-expected-actor"), f.scope.actorId); assert.equal(request.redirect, "error");
    if (request.method === "GET") return Response.json({ contractVersion: "website-sales-service-project-write-v1", readOnly: true, data: f.snapshot });
    assert.equal(request.method, "POST"); assert.equal(request.headers.get("x-novalure-csrf-token"), "synthetic-service-project-csrf");
    const body = await request.clone().json() as Body; posts.push(body);
    assert.equal(request.headers.get("idempotency-key"), body.idempotencyKey); assert.equal(request.headers.get("x-correlation-id"), body.correlationId);
    return action(body);
  }) as typeof fetch;
  return posts;
}
function permissionReceipt(f: ReturnType<typeof permissionFixture>, body: Body, recovered = false) {
  return { contractVersion: "website-sales-service-project-write-v1", persisted: true, replayed: recovered,
    ...(recovered ? { status: "COMMITTED" } : {}), commandId: f.commandId, auditReference: f.auditReference,
    data: { ...f.snapshot, version: Number(body.expectedPermissionVersion) + 1, canEditDeals: body.canEditDeals, authorityReference: body.authorityReference } };
}
test("project-write permission reads and exact versioned changes keep all other flags closed", async () => {
  const f = permissionFixture();
  const posts = permissionTransport(f, body => { assert.deepEqual({ ...body, idempotencyKey: "omitted", correlationId: "omitted" },
    { operation: "set", ...f.writeFields, idempotencyKey: "omitted", correlationId: "omitted" }); return Response.json(permissionReceipt(f, body)); });
  const read = await projectWrite.readServiceProjectPermission(f.scope, f.writeFields, new AbortController().signal);
  assert.equal(read.version, 0); assert.equal(read.canEditDeals, false); assert.equal(posts.length, 0);
  const saved = await projectWrite.setServiceProjectWrite(f.scope, f.writeFields, new AbortController().signal);
  assert.equal(saved.version, 1); assert.equal(saved.canEditDeals, true); assert.equal(saved.canMoveDeals, false);
  assert.equal(saved.canCloseDeals, false); assert.equal(saved.canReopenDeals, false); assert.equal(storage.size, 0);
});
test("unknown project-write changes block new provisioning, retain exact bytes and reconcile without retry", async () => {
  const f = permissionFixture(), sent = permissionTransport(f, () => { throw Error("SYNTHETIC lost response"); });
  await assert.rejects(projectWrite.setServiceProjectWrite(f.scope, f.writeFields, new AbortController().signal));
  const original = sent[0]!, serialized = storedOriginal()[1];
  assert.equal(projectWrite.getServiceProjectWritePending(f.scope)?.state, "UNKNOWN");
  await assert.rejects(provision(f)); await assert.rejects(projectWrite.setServiceProjectWrite(f.scope, f.writeFields, new AbortController().signal));
  permissionTransport(f, body => { assert.deepEqual({ ...body, operation: "set" }, original);
    return Response.json({ contractVersion: "website-sales-service-project-write-v1", status: "NOT_FOUND", persisted: false }); });
  assert.equal(await projectWrite.reconcileServiceProjectWrite(f.scope, new AbortController().signal), null);
  assert.equal(storedOriginal()[1], serialized);
  permissionTransport(f, () => new Response(null, { status: 403 }));
  await assert.rejects(projectWrite.reconcileServiceProjectWrite(f.scope, new AbortController().signal)); assert.equal(storedOriginal()[1], serialized);
  permissionTransport(f, body => { assert.deepEqual({ ...body, operation: "set" }, original); return Response.json(permissionReceipt(f, body, true)); });
  assert.equal((await projectWrite.reconcileServiceProjectWrite(f.scope, new AbortController().signal))?.version, 1); assert.equal(storage.size, 0);
});
test("foreign permission receipts and context changes cannot confirm or continue a project-write command", async () => {
  const f = permissionFixture(); permissionTransport(f, body => { const response = permissionReceipt(f, body); response.data.canMoveDeals = true; return Response.json(response); });
  await assert.rejects(projectWrite.setServiceProjectWrite(f.scope, f.writeFields, new AbortController().signal));
  assert.equal(projectWrite.getServiceProjectWritePending(f.scope)?.state, "UNKNOWN");
  const changed = { ...f.scope, contextProjectId: randomUUID() };
  assert.equal(projectWrite.getServiceProjectWritePending(changed)?.state, "SCOPE_CHANGED");
  const posts = permissionTransport(f, () => { throw Error("no foreign-context POST"); });
  await assert.rejects(projectWrite.reconcileServiceProjectWrite(changed, new AbortController().signal)); assert.equal(posts.length, 0);
});
