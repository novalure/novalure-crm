import assert from "node:assert/strict";
import { randomBytes, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { startServiceActorProfileFixture } from "./lib/service-actor-profile-fixture";
import { closeLocalTestPool } from "../src/lib/db/local-test-transport";
import { getLoginChallengeView, getRequestSession, type AppSession } from "../src/lib/auth/session";
import { createTotpCode } from "../src/lib/auth/mfa";
import { createMembershipPasswordResetLink, requestPasswordReset } from "../src/lib/auth/password-reset";
import { inviteSettingsWorkspaceUser, updateSettingsWorkspaceUser } from "../src/lib/db/settings-access-repositories";
import { provisionWebsiteSalesServiceActor, type ServiceActorProvisionInput } from "../src/lib/db/website-sales-service-actor-repository";
import type { TenantPool } from "../src/lib/db/tenant-client";
import type { ServiceProjectWriteInput } from "../src/lib/db/website-sales-service-project-write-repository";
import type { ServiceProjectPermission } from "../src/lib/website-sales-service-project-write-client";
import type { PoolClient } from "pg";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT, type CrmMachineAuthOptions } from "../src/lib/crm-machine-auth";
import { handleWebsiteSalesMachine, websiteSalesMachineContract, websiteSalesMachinePath,
  websiteSalesMachineDelegationDomain, type WebsiteSalesMachineRequest, type WebsiteSalesMachineOptions } from "../src/lib/website-sales-machine";
import { registerWebsiteSalesMachineAccess, type WebsiteSalesMachineRegistration, type WebsiteSalesRegistrationOptions } from "../src/lib/website-sales-machine-registration";

type ActorData = { id: string; authIdentityId: string; identityPurpose: string; workloadRegistered: boolean; grantRegistered: boolean };
type ResultBody = { data?: ActorData; persisted?: boolean; replayed?: boolean; status?: string; code?: string; auditReference?: string; commandId?: string };
const sqlCode = (error: unknown) => error && typeof error === "object" && "code" in error ? String(error.code) : "";
const statusCode = (error: unknown) => error && typeof error === "object" && "status" in error ? Number(error.status) : 0;

// Source-only prepared test. Execute only through the ordinary isolated CI entry
// after Root applies this patch and the exact shared auth-schema fixture hook.
test("service identities: real cookie/MFA/CSRF provisioner, restricted owners, atomic purpose and replay fences", { timeout: 240_000 }, async t => {
  const f = await startServiceActorProfileFixture({ serviceProjectWrite: true });
  const envNames = ["DATABASE_URL", "NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "NOVALURE_SESSION_SECRET", "NOVALURE_APP_ORIGIN", "NOVALURE_AUTH_STRICT", "NOVALURE_AUTH_ENCRYPTION_KEY", "NOVALURE_AUTH_RATE_LIMIT_SECRET"];
  const originalEnv = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch; let server: Server | undefined, origin = "";
  const externalAttempts: string[] = [], relayErrors: unknown[] = [];
  const cookies = new Map<string, string>();
  let personal: AppSession, original: ServiceActorProvisionInput, receipt: ResultBody & { data: ActorData };
  let verifyProjectWriteGrantLifecycle: ((prior: WebsiteSalesMachineRegistration,
    assertRead: (grantId: string, expectedStatus: number) => Promise<void>) => Promise<void>) | undefined;
  const jar = () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  try {
    Object.assign(process.env, { DATABASE_URL: `postgresql://${f.db.role}@127.0.0.1:${f.db.port}/neondb`, NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", NOVALURE_AUTH_STRICT: "1",
      NOVALURE_SESSION_SECRET: randomBytes(48).toString("base64url"), NOVALURE_AUTH_ENCRYPTION_KEY: randomBytes(48).toString("hex"), NOVALURE_AUTH_RATE_LIMIT_SECRET: randomBytes(48).toString("hex") });
    const loginRoute = await import("../src/app/api/auth/login/route"), csrfRoute = await import("../src/app/api/auth/csrf/route"), provisionRoute = await import("../src/app/api/settings/access/service-actors/route");
    const projectPermissionRoute = await import("../src/app/api/settings/access/service-actors/project-permission/route");
    server = createServer(async (incoming, outgoing) => {
      try {
        const url = new URL(incoming.url ?? "/", origin), headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(",") : value);
        const chunks: Buffer[] = []; let bytes = 0;
        for await (const chunk of incoming) { bytes += chunk.length; assert.ok(bytes <= 32768); chunks.push(Buffer.from(chunk)); }
        const request = new Request(url, { method: incoming.method, headers, ...(incoming.method === "GET" ? {} : { body: Buffer.concat(chunks).toString("utf8") }) });
        const response = url.pathname === "/api/auth/login" ? await loginRoute.POST(request)
          : url.pathname === "/api/auth/csrf" ? await csrfRoute.GET(request)
            : url.pathname === "/api/settings/access/service-actors" ? await provisionRoute.POST(request)
              : url.pathname === "/api/settings/access/service-actors/project-permission" ? await (incoming.method === "GET" ? projectPermissionRoute.GET(request) : projectPermissionRoute.POST(request))
                : new Response("Not found", { status: 404 });
        for (const [name, value] of response.headers) if (name !== "set-cookie") outgoing.setHeader(name, value);
        const setCookies = response.headers.getSetCookie(); if (setCookies.length) outgoing.setHeader("set-cookie", setCookies);
        outgoing.writeHead(response.status); outgoing.end(await response.text());
      } catch (error) { relayErrors.push(error); outgoing.writeHead(500, { "content-type": "application/json" }); outgoing.end('{"code":"LOCAL_RELAY_FAILURE"}'); }
    });
    await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(0, "127.0.0.1", resolve); });
    const address = server.address(); assert.ok(address && typeof address === "object"); origin = `http://127.0.0.1:${address.port}`;
    process.env.NOVALURE_APP_ORIGIN = origin;
    // The same loopback transport is the ONLY allowed network. A regression in
    // invite/reset must fail rather than contact a configured provider.
    globalThis.fetch = async (input, init) => { const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== origin) { externalAttempts.push(url.origin); throw Error("External transport denied by synthetic fixture"); }
      return originalFetch(input, init); };
    const request = async (pathname: string, init: RequestInit = {}, useCookie = true) => {
      const headers = new Headers(init.headers); headers.set("origin", origin); headers.set("sec-fetch-site", "same-origin");
      if (useCookie && cookies.size) headers.set("cookie", jar());
      const response = await fetch(origin + pathname, { ...init, headers, redirect: "manual" });
      if (useCookie) for (const value of response.headers.getSetCookie()) { const [pair] = value.split(";"); const at = pair!.indexOf("="); const name = pair!.slice(0, at), content = pair!.slice(at + 1); if (content) cookies.set(name, content); else cookies.delete(name); }
      return response;
    };
    const form = (body: Record<string, string>, useCookie = true) => request("/api/auth/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) }, useCookie);
    const csrf = async (path = "/api/settings/access/service-actors") => { const response = await request("/api/auth/csrf?" + new URLSearchParams({ method: "POST", path })); assert.equal(response.status, 200);
      const value = await response.json() as { csrfToken: string }; assert.ok(value.csrfToken); return value.csrfToken; };
    const input = (extra: Partial<ServiceActorProvisionInput> = {}): ServiceActorProvisionInput => ({ operation: "provision", projectId: f.projectId,
      email: `synthetic-service-${randomUUID()}@example.invalid`, name: "SYNTHETIC noninteractive Sales actor", authorityReference: "SYNTHETIC source-only service-actor acceptance",
      idempotencyKey: randomUUID(), correlationId: randomUUID(), ...extra });
    const post = async (body: ServiceActorProvisionInput, token?: string) => { const response = await request("/api/settings/access/service-actors", { method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": body.idempotencyKey, "x-correlation-id": body.correlationId, ...(token ? { "x-novalure-csrf-token": token } : {}) }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as ResultBody }; };
    const call = async (body: ServiceActorProvisionInput) => post(body, await csrf());
    const effects = async () => (await f.db.admin.query(`select
      (select count(*)::int from auth_identities where identity_purpose='website_sales_service') identities,
      (select count(*)::int from workspace_users u join auth_identities i on i.id=u.auth_identity_id where i.identity_purpose='website_sales_service') members,
      (select count(*)::int from project_pipeline_permissions p join auth_identities i on i.service_actor_user_id=p.user_id where i.identity_purpose='website_sales_service') permissions,
      (select count(*)::int from crm_command_receipts where operation='website_sales.service_actor.provision') receipts,
      (select count(*)::int from crm_domain_events where event_type='website_sales.service_actor.provision') events`)).rows[0];

    await t.test("ordinary password and real TOTP enrollment create a persisted human cookie", async () => {
      const login = await form({ email: f.operator.email, password: f.operator.password, returnTo: "/" }); assert.equal(login.status, 303);
      assert(!cookies.has("novalure_session"));
      const challenge = await getLoginChallengeView(new Headers({ cookie: jar() })); assert.equal(challenge?.kind, "mfa_enrollment");
      assert(challenge && challenge.kind === "mfa_enrollment");
      const code = createTotpCode(challenge.secret); assert.ok(code);
      const verified = await form({ flow: "challenge", code, recoveryCodesSaved: "1", returnTo: "/" }); assert.equal(verified.status, 303);
      assert(cookies.has("novalure_session"));
      const saved = await getRequestSession(new Request(origin, { headers: { cookie: jar() } })); assert(saved);
      assert.equal(saved.source, "cookie"); assert.equal(saved.userId, f.operator.userId); assert.equal(saved.authIdentityId, f.operator.authIdentityId);
      assert(saved.authSessionId && saved.mfaVerifiedAt); personal = saved;
    });
    await t.test("CSRF and nonpersonal sources cannot provision", async () => {
      const before = await effects(); assert.equal((await post(input())).status, 403);
      const opts = { pool: f.db.pool as unknown as TenantPool };
      for (const source of ["database", "headers", "demo"] as const) await assert.rejects(provisionWebsiteSalesServiceActor({ ...personal, source }, input(), opts), e => sqlCode(e) === "FORBIDDEN");
      await assert.rejects(provisionWebsiteSalesServiceActor({ ...personal, serviceIdentity: { identityId: "synthetic", role: "Evelyn.Service", consumer: "EVELYN", environment: "production", jtiHash: "a".repeat(64) } }, input(), opts), e => sqlCode(e) === "FORBIDDEN");
      assert.deepEqual(await effects(), before);
    });
    await t.test("actual restricted function creates one exact disabled purpose/member/READ-only project grant", async () => {
      original = input(); const result = await call(original); assert.equal(result.status, 200, JSON.stringify(result.body)); assert(result.body.data); receipt = { ...result.body, data: result.body.data };
      assert.equal(receipt.persisted, true); assert.equal(receipt.replayed, false);
      const data = receipt.data; assert.equal(data.identityPurpose, "website_sales_service"); assert.equal(data.workloadRegistered, false); assert.equal(data.grantRegistered, false);
      const saved = (await f.db.admin.query(`select i.identity_purpose,i.credential_state,i.disabled_at is not null disabled,
        i.password_hash is null and i.password_changed_at is null and i.mfa_secret_ciphertext is null and i.mfa_enabled_at is null no_credentials,
        i.service_actor_user_id=u.id and i.service_workspace_id=u.workspace_id and i.id=u.auth_identity_id bound,
        i.service_authority_reference,u.role,u.product_role,u.status,p.can_read,p.can_edit_deals,p.can_move_deals,p.can_close_deals,p.can_reopen_deals
        from auth_identities i join workspace_users u on u.id=i.service_actor_user_id join project_pipeline_permissions p on p.user_id=u.id and p.project_id=$2 where i.id=$1`, [data.authIdentityId, f.projectId])).rows[0];
      assert.deepEqual(saved, { identity_purpose: "website_sales_service", credential_state: "disabled", disabled: true, no_credentials: true, bound: true, service_authority_reference: original.authorityReference,
        role: "agent", product_role: "novalure_operator", status: "active", can_read: true, can_edit_deals: false, can_move_deals: false, can_close_deals: false, can_reopen_deals: false });
      assert.deepEqual(await effects(), { identities: 1, members: 1, permissions: 1, receipts: 1, events: 1 });
    });
    await t.test("explicit service-project permission CAS, replay and revocation use the same real Owner route", async () => {
      const path = "/api/settings/access/service-actors/project-permission";
      type Reply = { data?: ServiceProjectPermission; persisted?: boolean; replayed?: boolean; commandId?: string; auditReference?: string; status?: string };
      const readPermission = async (actor = receipt.data.id, project = f.projectId) => request(path + "?" + new URLSearchParams({ workspaceId: f.workspaceId, projectId: project, serviceActorId: actor }),
        { headers: { "x-novalure-expected-actor": personal.userId } });
      const read = async (actor = receipt.data.id) => { const response = await readPermission(actor); assert.equal(response.status, 200); return (await response.json() as { data: ServiceProjectPermission }).data; };
      const command = (state: ServiceProjectPermission, canEditDeals: boolean): ServiceProjectWriteInput => ({ operation: "set", projectId: state.projectId,
        serviceActorId: state.serviceActorId, permissionId: state.permissionId, serviceAuthorityReference: state.serviceAuthorityReference,
        expectedPermissionVersion: state.version, canEditDeals, authorityReference: "SYNTHETIC explicit service permission authority",
        idempotencyKey: randomUUID(), correlationId: randomUUID() });
      const update = async (body: ServiceProjectWriteInput, secure = true, actor = personal.userId) => {
        const response = await request(path, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": body.idempotencyKey,
          "x-correlation-id": body.correlationId, "x-novalure-expected-actor": actor, ...(secure ? { "x-novalure-csrf-token": await csrf(path) } : {}) }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() as Reply };
      };
      const flags = (state: ServiceProjectPermission) => ({ read: state.canRead, edit: state.canEditDeals, move: state.canMoveDeals, close: state.canCloseDeals, reopen: state.canReopenDeals });
      const machineCounts = async () => (await f.db.admin.query("select (select count(*)::int from crm_website_sales_machine_workloads) workloads,(select count(*)::int from crm_website_sales_machine_grants) grants")).rows[0];
      const initial = await read(), beforeMachine = await machineCounts();
      assert.equal(initial.version, 0); assert.equal(initial.serviceAuthorityReference, original.authorityReference);
      assert.deepEqual(flags(initial), { read: true, edit: false, move: false, close: false, reopen: false });
      assert.equal((await readPermission(f.operator.userId)).status, 403); assert.equal((await readPermission(receipt.data.id, f.foreignProjectId)).status, 403);
      const grant = command(initial, true);
      assert.equal((await update(grant, false)).status, 403); assert.equal((await update(grant, true, randomUUID())).status, 403);
      const committed = await update(grant); assert.equal(committed.status, 200); assert.equal(committed.body.data?.version, 1);
      assert.deepEqual(flags(committed.body.data!), { read: true, edit: true, move: false, close: false, reopen: false });
      assert.deepEqual(await machineCounts(), beforeMachine, "permission mutation never registers a workload or grant");
      const replay = await update(grant); assert.equal(replay.status, 200); assert.equal(replay.body.replayed, true); assert.equal(replay.body.auditReference, committed.body.auditReference);
      const reconciled = await update({ ...grant, operation: "reconcile" }); assert.equal(reconciled.body.status, "COMMITTED"); assert.deepEqual(reconciled.body.data, committed.body.data);
      assert.equal((await update({ ...grant, idempotencyKey: randomUUID(), correlationId: randomUUID() })).status, 409);
      const revoked = await update(command((await read()), false)); assert.equal(revoked.status, 200); assert.equal(revoked.body.data?.version, 2);
      assert.deepEqual(flags(await read()), { read: true, edit: false, move: false, close: false, reopen: false });
      await update(grant); assert.equal((await read()).version, 2); assert.equal((await read()).canEditDeals, false, "receipt replay never re-grants a revoked permission");
      assert.deepEqual(await machineCounts(), beforeMachine);

      // The fixture's original identity slot belongs to f.legacy. Preserve the
      // existing M3 legacy/READ replacement proof before extending that actual
      // READ winner through the same legitimate original-authority lifecycle.
      verifyProjectWriteGrantLifecycle = async (prior, assertRead) => {
        assert.equal(prior.workloadActorId, receipt.data.id); assert.equal(prior.actorId, receipt.data.id);
        assert.deepEqual(prior.scopes, ["crm.website-sales.read"]);
        await assertRead(prior.grantId, 200);
        type PriorSnapshot = { workload: Record<string, unknown>; grants: Record<string, unknown>[]; events: Record<string, unknown>[] };
        const priorSnapshot = async () => (await f.db.admin.query(`select jsonb_build_object(
          'workload',(select to_jsonb(w) from crm_website_sales_machine_workloads w where id=$1 and workspace_id=$3),
          'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb) from crm_website_sales_machine_grants g where workload_id=$1 and workspace_id=$3),
          'events',(select coalesce(jsonb_agg(to_jsonb(e) order by grant_id,nonce),'[]'::jsonb) from crm_website_sales_machine_events e where grant_id=$2 and workspace_id=$3)) data`,
        [prior.workloadId, prior.grantId, f.workspaceId])).rows[0].data as PriorSnapshot;
        const before = await priorSnapshot(); assert.equal(before.workload.revoked_at, null);
        assert.deepEqual(before.grants.map(value => value.id), [prior.grantId]);
        const next = f.registration({ workloadActorId: receipt.data.id, actorId: receipt.data.id,
          scopes: ["crm.website-sales.read", "crm.website-sales.observe", "crm.website-sales.reconcile"],
          authorityReference: "SYNTHETIC READ-to-WRITE replacement " + randomUUID(),
          replacesWorkload: { workloadId: prior.workloadId, authorityReference: prior.authorityReference } });
        let reconciliations = 0;
        assert.equal((await update(command(await read(), true))).status, 200);
        await f.register(next, { assertOriginalOperationsReconciled: async binding => {
          assert.equal(binding.workloadId, prior.workloadId); assert.equal(binding.workspaceId, f.workspaceId);
          assert.equal(binding.actorId, prior.workloadActorId); assert.equal(binding.authorityReference, prior.authorityReference);
          assert.deepEqual(binding.grantIds, [prior.grantId]); assert.deepEqual(await priorSnapshot(), before);
          // This isolated fixture has no external sender or UNKNOWN queue. Its
          // exact original events must have resolved outcomes; no host claim.
          assert(before.events.length > 0);
          assert(before.events.every(event => event.outcome === "SUCCESS" || event.outcome === "NOT_FOUND"));
          reconciliations++;
        } });
        assert.equal(reconciliations, 1);
        const retired = await priorSnapshot(); assert(retired.workload.revoked_at);
        assert.deepEqual({ ...retired.workload, revoked_at: before.workload.revoked_at }, before.workload);
        assert.deepEqual(retired.grants, before.grants); assert.deepEqual(retired.events, before.events);
        const live = (await f.db.admin.query("select id from crm_website_sales_machine_workloads where identity_id=$1 and revoked_at is null", [before.workload.identity_id])).rows;
        assert.deepEqual(live.map(value => value.id), [next.workloadId]);
        const profile = (await f.db.admin.query(`select w.actor_user_id workload_actor,g.actor_user_id grant_actor,
          w.service_actor_profile workload_profile,g.service_actor_profile grant_profile,g.scopes
          from crm_website_sales_machine_workloads w join crm_website_sales_machine_grants g on g.workload_id=w.id
          where w.id=$1 and g.id=$2`, [next.workloadId, next.grantId])).rows[0];
        assert.deepEqual(profile, { workload_actor: receipt.data.id, grant_actor: receipt.data.id,
          workload_profile: "noninteractive_v1", grant_profile: "noninteractive_v1", scopes: [...next.scopes] });
        await assertRead(prior.grantId, 403); await assertRead(next.grantId, 200);
        assert.deepEqual(await priorSnapshot(), retired, "old grant denial preserves its original history");
        assert.equal((await update(command(await read(), false))).status, 200);
        const afterRevoke = await read(); assert.equal(afterRevoke.version, 4); assert.equal(afterRevoke.canEditDeals, false);
        await assertRead(next.grantId, 403);
        assert.equal((await update(command(afterRevoke, true))).status, 403, "an unretired old write grant prevents implicit reactivation");
        assert.equal((await read()).version, 4);
        const contenders = [command(afterRevoke, false), command(afterRevoke, false)];
        const concurrent = await Promise.all(contenders.map(value => update(value)));
        assert.deepEqual(concurrent.map(value => value.status).sort(), [200, 409]); assert.equal((await read()).version, 5);
      };

      const extra = await call(input()); assert.equal(extra.status, 200); assert(extra.body.data);
      await f.db.admin.query("update workspace_users set status='suspended' where id=$1", [extra.body.data.id]);
      const suspended = await read(extra.body.data.id); assert.equal(suspended.memberStatus, "suspended");
      assert.equal((await update(command(suspended, false))).status, 200, "revocation does not require reactivating a service member");
      assert.equal((await update(command(await read(extra.body.data.id), true))).status, 403);
    });
    await t.test("response loss, exact replay and reconciliation retain original IDs/audit; changed bytes conflict", async () => {
      // Consume and discard a real successful HTTP response, then retain the
      // original request bytes. No fake COMMIT/outcome is supplied to the server.
      const lost = input(); assert.equal((await post(lost, await csrf())).status, 200);
      const before = await effects(), recovered = await call({ ...lost, operation: "reconcile" }); assert.equal(recovered.status, 200);
      assert.equal(recovered.body.status, "COMMITTED"); const repeated = await call(lost); assert.equal(repeated.status, 200);
      assert.equal(repeated.body.auditReference, recovered.body.auditReference); assert.deepEqual(repeated.body.data, recovered.body.data);
      const firstAgain = await call(original); assert.equal(firstAgain.body.auditReference, receipt.auditReference); assert.deepEqual(firstAgain.body.data, receipt.data);
      const changed = await call({ ...original, name: "SYNTHETIC changed original bytes" }); assert.equal(changed.status, 409); assert.equal(changed.body.code, "IDEMPOTENCY_CONFLICT"); assert.deepEqual(await effects(), before);
    });
    await t.test("global active/reset/disabled human and service collisions are never adopted", async () => {
      for (const state of ["active", "reset_required", "disabled"]) {
        const human = await f.human(`collision-${state}`);
        await f.db.admin.query("update auth_identities set credential_state=$2,disabled_at=case when $2='disabled' then clock_timestamp() else null end where id=$1", [human.authIdentityId, state]);
        const before = await effects(), row = (await f.db.admin.query("select to_jsonb(i) data from auth_identities i where id=$1", [human.authIdentityId])).rows[0].data;
        assert.equal((await call(input({ email: human.email.toUpperCase() }))).status, 409); assert.deepEqual(await effects(), before);
        assert.deepEqual((await f.db.admin.query("select to_jsonb(i) data from auth_identities i where id=$1", [human.authIdentityId])).rows[0].data, row);
      }
      const before = await effects(); assert.equal((await call(input({ email: original.email }))).status, 409); assert.deepEqual(await effects(), before);
    });
    await t.test("foreign project denies effects under the actual owner project-access contract", async () => {
      const before = await effects(); assert.equal((await call(input({ projectId: f.foreignProjectId }))).status, 403);
      // crm_workspace_manager grants this genuine owner project authority. A
      // per-project permission-row change is therefore not an owner revocation.
      assert.deepEqual(await effects(), before);
    });
    await t.test("revoked/expired/non-MFA sessions and fresh owner demotion deny replay and reconcile without receipt disclosure", async () => {
      const before = await effects();
      for (const mode of ["revoked", "expired", "mfa", "role"] as const) {
        const tokens = [await csrf(), await csrf(), await csrf()];
        const savedSession = (await f.db.admin.query("select created_at,expires_at,mfa_verified_at,revoked_at,revoked_reason from auth_sessions where id=$1", [personal.authSessionId])).rows[0];
        try {
          if (mode === "role") await f.db.admin.query("update workspace_users set role='agent',product_role='viewer' where id=$1", [f.operator.userId]);
          else if (mode === "expired") await f.db.admin.query("update auth_sessions set created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' where id=$1", [personal.authSessionId]);
          else await f.db.admin.query(`update auth_sessions set ${mode === "revoked" ? "revoked_at=clock_timestamp(),revoked_reason='SYNTHETIC test revocation'" : "mfa_verified_at=null"} where id=$1`, [personal.authSessionId]);
          for (const [i, body] of [input(), original, { ...original, operation: "reconcile" as const }].entries()) {
            const denied = await post(body, tokens[i]); assert([401, 403].includes(denied.status)); assert(!("data" in denied.body)); assert(!("auditReference" in denied.body));
          }
          await assert.rejects(provisionWebsiteSalesServiceActor(personal, { ...original, operation: "reconcile" }, { pool: f.db.pool as unknown as TenantPool }), e => [401, 403].includes(statusCode(e)) && ["SESSION_REVOKED", "FORBIDDEN", "DATA_SCOPE_DENIED"].includes(sqlCode(e)));
        } finally {
          await f.db.admin.query("update workspace_users set role='owner',product_role='platform_admin' where id=$1", [f.operator.userId]);
          await f.db.admin.query("update auth_sessions set created_at=$2,expires_at=$3,mfa_verified_at=$4,revoked_at=$5,revoked_reason=$6 where id=$1", [personal.authSessionId, savedSession.created_at, savedSession.expires_at, savedSession.mfa_verified_at, savedSession.revoked_at, savedSession.revoked_reason]);
        }
      }
      assert.deepEqual(await effects(), before);
    });
    await t.test("member insert failure rolls the earlier identity insert and receipt/event back atomically", async () => {
      const rejected = input(), before = await effects();
      await f.owner.query("alter table workspace_users add constraint qa_service_member_failure check(email<>$tag$" + rejected.email + "$tag$)");
      try { assert.equal((await call(rejected)).status, 400); assert.deepEqual(await effects(), before);
        assert.equal((await f.db.admin.query("select count(*)::int n from auth_identities where normalized_email=$1", [rejected.email])).rows[0].n, 0); }
      finally { await f.owner.query("alter table workspace_users drop constraint qa_service_member_failure"); }
      const missing = await call({ ...rejected, operation: "reconcile" }); assert.equal(missing.status, 200); assert.equal(missing.body.status, "NOT_FOUND");
    });
    await t.test("concurrent distinct commands for one global email yield one complete identity", async () => {
      const a = input(), b = input({ email: a.email.toUpperCase() }), before = await effects(), tokens = [await csrf(), await csrf()];
      const results = await Promise.all([post(a, tokens[0]), post(b, tokens[1])]); assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.deepEqual(await effects(), Object.fromEntries(Object.entries(before).map(([key, value]) => [key, Number(value) + 1])));
    });
    await t.test("210 legacy workload plus original human delegation remains valid; new grants cannot extend that human workload", async () => {
      await f.asRole("crm_website_sales_metadata_owner", async c => {
        const locked = await c.query("select id from crm_lock_website_sales_machine_grant($1,$2)", [f.legacy.workloadId, f.legacy.grantId]); assert.equal(locked.rows.length, 1); assert.equal(locked.rows[0].id, f.legacy.grantId);
        await assert.rejects(c.query("update crm_website_sales_machine_workloads set service_actor_profile='noninteractive_v1' where id=$1", [f.legacy.workloadId]), e => sqlCode(e) === "42501");
      });
      const newGrant = f.registration({ workloadId: f.legacy.workloadId }); await assert.rejects(f.register(newGrant), /SALES_SCOPE_NOT_GRANTED/);
      assert.equal((await f.db.admin.query("select count(*)::int n from crm_website_sales_machine_grants where id=$1", [newGrant.grantId])).rows[0].n, 0);
    });
    await t.test("M3 replacement uses exact original authority, atomic rollback, one shared role lease and original receipts", async () => {
      const META = "crm_website_sales_metadata_owner" as const;
      // Same injected verifier / genuine handler / Ed25519 contract as the
      // existing machine suite. This is not native OIDC or a new transport.
      const bearer = `eyJ${"a".repeat(20)}.${"b".repeat(24)}.${"c".repeat(24)}`;
      const auth = (clock: Date): CrmMachineAuthOptions => {
        const seconds = Math.floor(clock.valueOf() / 1000);
        return { now: clock, env: { CRM_MACHINE_AUTH_ENABLED: "1", VERCEL_ENV: "production", NODE_ENV: "production" }, verifier: async () => ({
          payload: { aud: CRM_MACHINE_AUDIENCE, iss: CRM_MACHINE_ISSUER, sub: CRM_MACHINE_SUBJECT, project_id: CRM_MACHINE_PROJECT_ID,
            owner_id: CRM_MACHINE_OWNER_ID, environment: CRM_MACHINE_ENVIRONMENT, iat: seconds - 5, nbf: seconds - 5, exp: seconds + 3600, jti: randomUUID() },
          protectedHeader: { alg: "RS256", typ: "JWT", kid: "synthetic-service-replacement" },
        }) } as CrmMachineAuthOptions;
      };
      const read = (): WebsiteSalesMachineRequest => ({ contractVersion: websiteSalesMachineContract, operation: "read",
        request: { projectId: f.projectId, companyId: f.legacy.companyId, locationId: f.legacy.locationId!, correlationId: randomUUID() } });
      const credential = (body: unknown, grantId: string, clock = new Date()) => {
        const issuedAt = Math.floor(clock.valueOf() / 1000), nonce = randomUUID();
        const payload = Buffer.from(JSON.stringify({ issuedAt, expiresAt: issuedAt + 60, nonce, requestHash: crmPayloadDigest(body) })).toString("base64url");
        return `v1.${grantId}.${payload}.${sign(null, Buffer.from(`${websiteSalesMachineDelegationDomain}.${grantId}.${payload}`), f.pair.privateKey).toString("base64url")}`;
      };
      const machine = async (body: WebsiteSalesMachineRequest, grantId: string, extra: WebsiteSalesMachineOptions = {}, signed = credential(body, grantId)) => {
        const response = await handleWebsiteSalesMachine(new Request("https://crm.example.invalid" + websiteSalesMachinePath, {
          method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-delegation": signed }, body: JSON.stringify(body),
        }), { pool: f.db.pool as unknown as TenantPool, machineAuth: auth(new Date()), ...extra });
        return { status: response.status, body: await response.json() as { code?: string; auditReference?: string } };
      };
      type LegacySnapshot = { workload: Record<string, unknown>; grants: unknown[]; events: unknown[]; actors: unknown[] };
      const snapshot = async () => (await f.db.admin.query(`select jsonb_build_object(
        'workload',(select to_jsonb(w) from crm_website_sales_machine_workloads w where id=$1),
        'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb) from crm_website_sales_machine_grants g where workload_id=$1),
        'events',(select coalesce(jsonb_agg(to_jsonb(e) order by grant_id,nonce),'[]'::jsonb) from crm_website_sales_machine_events e where grant_id=$2),
        'actors',(select jsonb_agg(jsonb_build_object('id',u.id,'workspace',u.workspace_id,'identity',u.auth_identity_id,'role',u.role,
          'productRole',u.product_role,'status',u.status,'purpose',i.identity_purpose,'credentialState',i.credential_state) order by u.id)
          from workspace_users u join auth_identities i on i.id=u.auth_identity_id where u.id=any($3::uuid[]))) data`,
        [f.legacy.workloadId, f.legacy.grantId, [f.legacy.workloadActorId, f.legacy.actorId]])).rows[0].data as LegacySnapshot;
      const totals = async () => (await f.db.admin.query(`select
        (select count(*)::int from crm_website_sales_machine_workloads) workloads,
        (select count(*)::int from crm_website_sales_machine_grants) grants,
        (select count(*)::int from crm_website_sales_machine_events) events`)).rows[0];
      const fks = async () => (await f.db.admin.query(`select conrelid::regclass::text relation,conname,pg_get_constraintdef(oid) definition from pg_constraint
        where contype='f' and conrelid in('crm_website_sales_machine_workloads'::regclass,'crm_website_sales_machine_grants'::regclass,
          'crm_website_sales_machine_events'::regclass,'crm_website_sales_commerce_sources'::regclass) order by conrelid,conname`)).rows;
      const oldBody = read(), oldSigned = credential(oldBody, f.legacy.grantId);
      assert.equal((await machine(oldBody, f.legacy.grantId, {}, oldSigned)).status, 200);
      const before = await snapshot(), beforeTotals = await totals(), beforeFks = await fks(); assert(before.events.length > 0); assert(beforeFks.length >= 3);
      const replacement = () => f.registration({ workloadActorId: receipt.data.id, actorId: receipt.data.id, authorityReference: "SYNTHETIC replacement " + randomUUID(),
        replacesWorkload: { workloadId: f.legacy.workloadId, authorityReference: f.legacy.authorityReference } });
      const reconcile: NonNullable<WebsiteSalesRegistrationOptions["assertOriginalOperationsReconciled"]> = async originalBinding => {
        assert.equal(originalBinding.workloadId, f.legacy.workloadId); assert.equal(originalBinding.workspaceId, f.workspaceId);
        assert.equal(originalBinding.actorId, f.legacy.workloadActorId); assert.equal(originalBinding.authorityReference, f.legacy.authorityReference);
        assert.deepEqual(originalBinding.grantIds, [f.legacy.grantId]);
        // The isolated fixture has no sender/UNKNOWN queue. Observe the exact
        // saved original tuple; do not fabricate a native-host readiness proof.
        const old = (await f.db.admin.query("select actor_user_id,authority_reference from crm_website_sales_machine_workloads where id=$1", [originalBinding.workloadId])).rows[0];
        assert.equal(old.actor_user_id, originalBinding.actorId); assert.equal(old.authority_reference, originalBinding.authorityReference);
      };
      await assert.rejects(f.register(replacement()), /SALES_ORIGINAL_OPERATIONS_RECONCILIATION_REQUIRED/);
      assert.deepEqual(await snapshot(), before); assert.deepEqual(await totals(), beforeTotals);
      const bad = { ...replacement(), companyId: randomUUID() };
      await assert.rejects(f.register(bad, { assertOriginalOperationsReconciled: reconcile }), e => sqlCode(e) === "23503");
      assert.deepEqual(await snapshot(), before); assert.deepEqual(await totals(), beforeTotals);
      assert.equal((await f.db.admin.query("select count(*)::int n from crm_website_sales_machine_workloads where id=$1", [bad.workloadId])).rows[0].n, 0);

      const contenders = [replacement(), replacement()];
      // One real SET lease covers BOTH connections. Calling f.asRole twice in
      // parallel would race the shared membership edge and is intentionally avoided.
      await f.asRole(META, async first => {
        const second = await f.owner.connect();
        const loseCommitReply = (client: PoolClient) => {
          let dropped = false;
          return { query: async (statement: string, params?: unknown[]) => {
            const result = await client.query(statement, params);
            if (!dropped && statement.trim().toLowerCase() === "commit") { dropped = true; throw Error("SYNTHETIC_LOST_REGISTRATION_COMMIT_REPLY"); }
            return result;
          } };
        };
        try {
          await second.query(`set role ${META}`); await second.query("select set_config('app.tenant_id',$1,false)", [f.workspaceId]);
          const outcomes = await Promise.allSettled([
            registerWebsiteSalesMachineAccess(loseCommitReply(first), contenders[0]!, { assertOriginalOperationsReconciled: reconcile }),
            registerWebsiteSalesMachineAccess(loseCommitReply(second), contenders[1]!, { assertOriginalOperationsReconciled: reconcile }),
          ]);
          assert(outcomes.every(result => result.status === "rejected"));
          const reasons = outcomes.map(result => result.status === "rejected" ? result.reason : null);
          assert.equal(reasons.filter(error => error instanceof Error && error.message === "SYNTHETIC_LOST_REGISTRATION_COMMIT_REPLY").length, 1);
          assert.equal(reasons.filter(error => sqlCode(error) === "23505").length, 1);
        } finally {
          try { await second.query("rollback"); await second.query("reset role"); await second.query("reset app.tenant_id"); }
          finally { second.release(); }
        }
      });
      const live = (await f.db.admin.query("select id,actor_user_id,service_actor_profile from crm_website_sales_machine_workloads where revoked_at is null")).rows;
      assert.equal(live.length, 1); const winner = contenders.find(candidate => candidate.workloadId === live[0].id); assert(winner);
      assert.equal(live[0].actor_user_id, receipt.data.id); assert.equal(live[0].service_actor_profile, "noninteractive_v1");
      const loser = contenders.find(candidate => candidate !== winner)!;
      assert.equal((await f.db.admin.query("select count(*)::int n from crm_website_sales_machine_workloads where id=$1", [loser.workloadId])).rows[0].n, 0);
      assert.equal((await f.db.admin.query("select count(*)::int n from crm_website_sales_machine_grants where id=$1", [loser.grantId])).rows[0].n, 0);
      const committed = await snapshot(); assert(committed.workload.revoked_at);
      assert.deepEqual({ ...committed.workload, revoked_at: before.workload.revoked_at }, before.workload);
      assert.deepEqual(committed.actors, before.actors); assert.deepEqual(committed.grants, before.grants); assert.deepEqual(committed.events, before.events);
      assert.deepEqual(await fks(), beforeFks);
      const committedTotals = await totals(); assert.deepEqual(committedTotals, { workloads: beforeTotals.workloads + 1, grants: beforeTotals.grants + 1, events: beforeTotals.events });
      let replayHookCalls = 0;
      const replay = await f.register(winner, { assertOriginalOperationsReconciled: async () => { replayHookCalls++; throw Error("Retired authority must not be invoked on replay"); } });
      assert.equal(replay.workloadId, winner.workloadId); assert.equal(replay.grantId, winner.grantId); assert.equal(replayHookCalls, 0);
      assert.deepEqual(await snapshot(), committed); assert.deepEqual(await totals(), committedTotals);
      await assert.rejects(f.register(f.legacy), /SALES_WORKLOAD_CONFLICT/);
      assert.equal((await machine(oldBody, f.legacy.grantId)).status, 403);
      const transplanted = credential(oldBody, f.legacy.grantId).split("."); transplanted[1] = winner.grantId;
      assert.equal((await machine(oldBody, winner.grantId, {}, transplanted.join("."))).status, 401);
      assert.deepEqual(await snapshot(), committed); assert.deepEqual(await totals(), committedTotals);
      assert.equal((await machine(read(), winner.grantId)).status, 200);

      for (const mode of ["expiry", "kill", "revocation"] as const) {
        const clock = new Date(), body = read(), proof = credential(body, winner.grantId, clock), barrierKey = "service-replacement-read:" + randomUUID();
        const blocker = await f.owner.connect(); let signal!: () => void;
        const entering = new Promise<void>(resolve => { signal = resolve; });
        const intercepted = { connect: async () => {
          const connection = await f.db.pool.connect(); let delayed = false;
          return { release: connection.release.bind(connection), query: async (...args: unknown[]) => {
            if (!delayed && typeof args[0] === "string" && args[0].includes("from crm_lock_active_member")) {
              delayed = true; const waiting = connection.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [barrierKey]); signal(); await waiting;
            }
            return Reflect.apply(connection.query, connection, args);
          } };
        } } as unknown as TenantPool;
        const eventsBefore = await totals(); let pending: Promise<Awaited<ReturnType<typeof machine>>> | undefined;
        try {
          await blocker.query("begin"); await blocker.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [barrierKey]);
          pending = machine(body, winner.grantId, { pool: intercepted, machineAuth: auth(clock) }, proof);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([entering, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error("Replacement read did not reach the scoped barrier")), 5000); })]); }
          finally { if (timer) clearTimeout(timer); }
          const deadline = Date.now() + 5000;
          while (!(await f.db.admin.query("select exists(select 1 from pg_stat_activity where usename=$1 and wait_event='advisory') waiting", [f.db.role])).rows[0].waiting) {
            assert(Date.now() < deadline, "actual PostgreSQL advisory wait must be observed"); await new Promise(resolve => setTimeout(resolve, 10));
          }
          if (mode === "expiry") clock.setTime(clock.valueOf() + 120000);
          else if (mode === "kill") await f.db.admin.query("update crm_website_sales_machine_workloads set kill_switch_active=true where id=$1", [winner.workloadId]);
          else await f.db.admin.query("update crm_website_sales_machine_workloads set revoked_at=clock_timestamp() where id=$1", [winner.workloadId]);
          await blocker.query("commit"); const denied = await pending;
          assert.equal(denied.status, mode === "expiry" ? 401 : 403); assert(!denied.body.auditReference); assert.deepEqual(await totals(), eventsBefore);
        } finally {
          await blocker.query("rollback"); blocker.release(); if (pending) await pending;
          if (mode === "kill") await f.db.admin.query("update crm_website_sales_machine_workloads set kill_switch_active=false where id=$1", [winner.workloadId]);
          if (mode === "revocation") await f.db.admin.query("update crm_website_sales_machine_workloads set revoked_at=null where id=$1", [winner.workloadId]);
        }
      }
      assert.deepEqual(await snapshot(), committed); assert.deepEqual(await fks(), beforeFks);
      assert.equal((await f.db.admin.query(`select count(*)::int n from crm_website_sales_machine_events e
        join crm_website_sales_machine_grants g on g.id=e.grant_id and g.workspace_id=e.workspace_id and g.actor_user_id=e.actor_user_id
          and g.project_id=e.project_id and g.company_id=e.company_id and g.department_id=e.department_id and g.agent_id=e.agent_id and g.task_id=e.task_id
        join crm_website_sales_machine_workloads w on w.id=g.workload_id and w.workspace_id=g.workspace_id where e.grant_id=$1`, [f.legacy.grantId])).rows[0].n, before.events.length);
      assert(verifyProjectWriteGrantLifecycle);
      await verifyProjectWriteGrantLifecycle(winner, async (grantId, expectedStatus) => {
        assert.equal((await machine(read(), grantId)).status, expectedStatus);
      });
    });
    await t.test("human login/reset/invite/reactivation and durable credential/purpose/member mutations stay closed", async () => {
      const member = String(receipt.data.id), identity = String(receipt.data.authIdentityId), before = await effects();
      const authBefore = (await f.db.admin.query("select (select count(*) from auth_password_reset_tokens) reset,(select count(*) from auth_sessions) sessions,(select count(*) from auth_login_challenges) challenges")).rows[0];
      const deniedLogin = await form({ email: original.email, password: f.operator.password }, false);
      assert.equal(new URL(deniedLogin.headers.get("location")!).searchParams.get("error"), "invalid_credentials"); assert(!deniedLogin.headers.getSetCookie().some(value => /^novalure_session=v2\./.test(value)));
      await assert.rejects(createMembershipPasswordResetLink({ language: "en", workspaceId: f.workspaceId, workspaceUserId: member }), /unavailable/);
      assert.deepEqual(await requestPasswordReset({ email: original.email, language: "en", request: new Request(origin + "/api/auth/password-reset", { method: "POST", headers: { origin, "sec-fetch-site": "same-origin" } }) }), { status: "ok" });
      const invite = await inviteSettingsWorkspaceUser({ session: personal, email: original.email, name: "SYNTHETIC prohibited invite", role: "agent", productRole: "novalure_operator" }); assert.equal(invite.ok, false); assert("status" in invite); assert.equal(invite.status, 403);
      for (const change of [{ status: "active" }, { role: "owner" }, { productRole: "novalure_sales" }]) { const denied = await updateSettingsWorkspaceUser({ session: personal, userId: member, ...change }); assert.equal(denied.ok, false); assert("status" in denied); assert.equal(denied.status, 403); }
      for (const [statement, params] of [
        ["update auth_identities set credential_state='active' where id=$1", [identity]], ["update auth_identities set password_hash='synthetic-forbidden' where id=$1", [identity]],
        ["update auth_identities set identity_purpose='human',service_actor_user_id=null,service_workspace_id=null,service_authority_reference=null where id=$1", [identity]],
        ["delete from auth_identities where id=$1", [identity]], ["update workspace_users set product_role='novalure_sales' where id=$1", [member]],
        ["insert into workspace_users(id,workspace_id,auth_identity_id,name,email,role,product_role,status) values($1,$2,$3,'SYNTHETIC forbidden alias',$4,'agent','novalure_operator','active')", [randomUUID(), f.foreignWorkspaceId, identity, original.email]],
      ] as [string, unknown[]][]) await assert.rejects(f.db.admin.query(statement, params), e => sqlCode(e) === "42501");
      await f.db.admin.query("update workspace_users set status='suspended' where id=$1", [member]);
      await assert.rejects(f.db.admin.query("update workspace_users set status='active' where id=$1", [member]), e => sqlCode(e) === "42501");
      assert.deepEqual((await f.db.admin.query("select (select count(*) from auth_password_reset_tokens) reset,(select count(*) from auth_sessions) sessions,(select count(*) from auth_login_challenges) challenges")).rows[0], authBefore);
      assert.deepEqual(await effects(), before); assert.deepEqual(externalAttempts, []);
    });
    await t.test("real NOINHERIT/NOBYPASS owner uses project FOR SHARE visibility but cannot update it", async () => {
      await f.asRole("crm_website_sales_service_identity_owner", async c => {
        await c.query("begin");
        const row = (await c.query("select id from projects where id=$1 for share", [f.projectId])).rows[0]; assert.equal(row?.id, f.projectId);
        const other = await f.owner.connect();
        try { await other.query("begin;set local lock_timeout='100ms'"); await assert.rejects(other.query("update projects set updated_at=clock_timestamp() where id=$1", [f.projectId]), e => sqlCode(e) === "55P03"); }
        finally { await other.query("rollback"); other.release(); }
        await c.query("savepoint direct_update"); await assert.rejects(c.query("update projects set updated_at=clock_timestamp() where id=$1", [f.projectId]), e => sqlCode(e) === "42501"); await c.query("rollback to direct_update");
        assert.equal((await c.query("select count(*)::int n from projects where id=$1", [f.foreignProjectId])).rows[0].n, 0); await c.query("rollback");
      });
      const profile = (await f.db.admin.query(`select not rolcanlogin and not rolinherit and not rolsuper and not rolbypassrls and not rolcreatedb and not rolcreaterole and not rolreplication safe,
        not has_schema_privilege(oid,'public','CREATE') no_create,not pg_has_role('novalure_app',oid,'MEMBER') and not pg_has_role('novalure_tenant_app',oid,'MEMBER') no_runtime_member,
        not pg_has_role('neondb_owner',oid,'SET') no_set,not exists(select 1 from pg_auth_members where member=r.oid) no_parents,
        not has_column_privilege(oid,'auth_identities','password_hash','SELECT') and not has_column_privilege(oid,'auth_identities','mfa_secret_ciphertext','SELECT') no_secret_read,
        not has_column_privilege(oid,'auth_identities','password_hash','UPDATE') no_password_write,
        not has_table_privilege(oid,'auth_identities','SELECT') and not has_table_privilege(oid,'auth_identities','INSERT') and not has_table_privilege(oid,'auth_identities','UPDATE') no_table_wide_auth,
        not exists(select 1 from pg_class where relowner=r.oid) no_relation_owner,
        (select count(*)=8 and bool_and(proconfig=array['search_path=pg_catalog, public']) and count(*) filter(where prosecdef)=5 from pg_proc where proowner=r.oid) exact_functions
        from pg_roles r where rolname='crm_website_sales_service_identity_owner'`)).rows[0];
      assert.deepEqual(profile, { safe: true, no_create: true, no_runtime_member: true, no_set: true, no_parents: true, no_secret_read: true, no_password_write: true, no_table_wide_auth: true, no_relation_owner: true, exact_functions: true });
      const tables = (await f.db.admin.query("select bool_and(c.relrowsecurity and c.relforcerowsecurity and c.relowner='crm_website_sales_metadata_owner'::regrole) safe from pg_class c where c.oid in('crm_website_sales_machine_workloads'::regclass,'crm_website_sales_machine_grants'::regclass,'crm_website_sales_machine_events'::regclass)")).rows[0]; assert.equal(tables.safe, true);
      assert.deepEqual(await f.originalObjects(), f.beforeStages);
    });
    assert.deepEqual(relayErrors, []); assert.deepEqual(externalAttempts, []);
    t.diagnostic("OBSERVED_CORE_PROFILE_PRESENCE " + JSON.stringify(f.observedCoreScope) + "; ABSENT_PROFILES_ARE_NOT_CURRENT_CORE_PROOF");
    t.diagnostic("LOCAL_SELECTED_ORIGINALS_ONLY; REAL_COOKIE_MFA_CSRF; NO_RUNTIME_GRANTS_OR_PROVIDER; NO_NATIVE_PRODUCTION_OR_16_DEPT_CLAIM");
  } finally {
    globalThis.fetch = originalFetch;
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); }
    await closeLocalTestPool(); for (const name of envNames) { if (originalEnv[name] === undefined) delete process.env[name]; else process.env[name] = originalEnv[name]; }
    await f.stop();
  }
});
