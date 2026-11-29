import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { applySalesSchema, startLocalSalesDb } from "./lib/local-sales-db.mjs";
import { seedSalesBrowser } from "./lib/sales-browser-fixture.mjs";
import { createCsrfToken } from "../src/lib/security/csrf-core";
import { closeLocalTestPool } from "../src/lib/db/local-test-transport";
import { countActiveWorkspaceProjects } from "../src/lib/crm-presentation-data";
import { withTenantTransaction } from "../src/lib/db/tenant-client";
import { hasProductCapability, productRoles } from "../src/lib/product-model";
import { GET as getCrmCore } from "../src/app/api/crm/core/route";
import { GET, POST, PATCH } from "../src/app/api/workspaces/route";

// Uses a new disposable loopback PostgreSQL database, real cookie/CSRF routes,
// and the existing runtime role/RLS. No provider credentials are consumed.
test("workspace settings commit with their audit and fail atomically", { timeout: 240_000 }, async t => {
  const db = await startLocalSalesDb();
  const keys = ["DATABASE_URL", "NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "NOVALURE_SESSION_SECRET", "NOVALURE_APP_ORIGIN", "NOVALURE_AUTH_STRICT", "NOVALURE_AUTH_ENCRYPTION_KEY", "NOVALURE_AUTH_RATE_LIMIT_SECRET"];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    await applySalesSchema(db);
    const fixture = await seedSalesBrowser(db);
    // Initial disposable Production profile: original table owners unchanged,
    // existing app column UPDATE present, tenant role column UPDATE absent.
    await db.admin.query("grant update(operating_model,customer_type,team_structure,active_calendar_provider,setup_state,updated_at) on workspaces to novalure_app");
    // Existing authentication/provisioning fixture rights, not installer grants.
    await db.admin.query(`grant update(role,status,product_role,updated_at,password_hash) on workspace_users to ${db.role}`);
    await db.admin.query(`grant select on auth_password_reset_tokens to ${db.role}; grant insert, update(used_at,exchanged_at) on auth_password_reset_tokens to ${db.role}`);
    const originalProfile = () => db.admin.query(`select jsonb_build_object(
      'owners', (select jsonb_agg(jsonb_build_object('table',c.relname,'owner',c.relowner,'rls',c.relrowsecurity,'forced',c.relforcerowsecurity) order by c.relname)
        from pg_class c where c.oid=any(array['workspaces'::regclass,'workspace_users'::regclass,'auth_sessions'::regclass,'auth_identities'::regclass])),
      'runtimeColumns', (select jsonb_agg(jsonb_build_object('role',r.rolname,'table',c.relname,'column',a.attname,'select',has_column_privilege(r.oid,c.oid,a.attnum,'SELECT'),'update',has_column_privilege(r.oid,c.oid,a.attnum,'UPDATE'),'references',has_column_privilege(r.oid,c.oid,a.attnum,'REFERENCES')) order by r.rolname,c.relname,a.attnum)
        from pg_roles r cross join pg_class c join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
        where r.rolname=any($1::text[]) and c.oid=any(array['workspaces'::regclass,'workspace_users'::regclass,'auth_sessions'::regclass,'auth_identities'::regclass])),
      'runtimeTables', (select jsonb_agg(jsonb_build_object('role',r.rolname,'table',c.relname,'privilege',p,'allowed',has_table_privilege(r.oid,c.oid,p)) order by r.rolname,c.relname,p)
        from pg_roles r cross join pg_class c cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
        where r.rolname=any($1::text[]) and c.oid=any(array['workspaces'::regclass,'workspace_users'::regclass,'auth_sessions'::regclass,'auth_identities'::regclass]))
      ) as profile`, [[db.role, "novalure_app", "novalure_tenant_app"]]).then(result => result.rows[0].profile);
    const beforeInstall = await originalProfile();
    const ownerSql = await readFile("migrations/staged/workspace_setup_owner.sql", "utf8");
    const runtimeSql = await readFile("migrations/staged/workspace_setup_runtime.sql", "utf8");
    const installer = await db.admin.connect();
    try {
      await installer.query("begin");
      await installer.query(ownerSql);
      // Existing operator owns this short CREATE/SET lease, not either SQL file.
      await installer.query("grant create on schema public to crm_workspace_setup_owner; set local role crm_workspace_setup_owner");
      await installer.query(runtimeSql);
      await installer.query("reset role; revoke create on schema public from crm_workspace_setup_owner");
      await installer.query("commit");
    } catch (error) {
      await installer.query("rollback");
      throw error;
    } finally { installer.release(); }
    assert.deepEqual(await originalProfile(), beforeInstall);
    const secret = randomBytes(48).toString("base64url"), origin = "http://127.0.0.1:3000";
    Object.assign(process.env, {
      DATABASE_URL: `postgresql://${db.role}@127.0.0.1:${db.port}/postgres`,
      NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", NOVALURE_SESSION_SECRET: secret,
      NOVALURE_APP_ORIGIN: origin, NOVALURE_AUTH_STRICT: "1",
      NOVALURE_AUTH_ENCRYPTION_KEY: randomBytes(40).toString("hex"),
      NOVALURE_AUTH_RATE_LIMIT_SECRET: randomBytes(40).toString("hex"),
    });
    const cookie = "v2." + randomBytes(32).toString("base64url");
    await db.admin.query("update auth_identities set mfa_enabled_at=now(),mfa_secret_ciphertext='SYNTHETIC-NOT-A-REAL-SECRET' where id=$1", [fixture.authIdentityId]);
    const authSessionId = randomUUID();
    await db.admin.query("insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at) values($1,$2,$3,$4,$5,now(),now()+interval '1 hour')", [authSessionId, createHash("sha256").update(cookie).digest("hex"), fixture.authIdentityId, fixture.userId, fixture.workspaceId]);
    const request = (path: string, method: string, body: unknown, requestCookie = cookie) => new Request(origin + path, {
      method, headers: { "content-type": "application/json", cookie: "novalure_session=" + requestCookie,
        origin, "sec-fetch-site": "same-origin", "x-novalure-csrf-token": createCsrfToken({
          method, pathname: path.split("?")[0], secret, sessionCookie: requestCookie,
        })!.token }, body: JSON.stringify(body),
    });
    const provision = await POST(request("/api/workspaces", "POST", {
      name: "SYNTHETIC workspace settings", projectName: "SYNTHETIC settings project",
      botName: "SYNTHETIC draft bot", websiteUrl: "https://example.com/synthetic-settings",
      customerType: "property_developer", requestId: randomUUID(),
    }));
    assert.equal(provision.status, 201, await provision.clone().text());
    const created = await provision.json(), workspaceId: string = created.workspace.id;
    const archivedProjectId = randomUUID();
    const path = `/api/workspaces?workspaceId=${workspaceId}`;
    const membership = (await db.admin.query("select id from workspace_users where workspace_id=$1 and auth_identity_id=$2", [workspaceId, fixture.authIdentityId])).rows[0].id;
    const saved = () => db.admin.query("select setup_state,operating_model,customer_type,team_structure,active_calendar_provider from workspaces where id=$1", [workspaceId]).then(result => result.rows[0]);
    const originBefore = (await db.admin.query("select setup_state from workspaces where id=$1", [fixture.workspaceId])).rows[0];
    const setupAuditCount = () => db.admin.query("select count(*)::int as n from audit_logs where workspace_id=$1 and action='workspace.setup_updated'", [workspaceId]).then(result => result.rows[0].n);
    const callLock = (sessionId: string | null = authSessionId, identityId: string | null = fixture.authIdentityId, actorId = membership, tenantId = workspaceId) =>
      withTenantTransaction({ actorId, workspaceId: tenantId }, tx => tx.query("select * from public.crm_lock_workspace_setup($1::uuid,$2::uuid)", [sessionId, identityId]));

    await t.test("standalone column owner preserves original owners, RLS and existing app/tenant privileges", async () => {
      for (const role of [db.role, "novalure_app", "novalure_tenant_app"]) {
        const acl = await db.admin.query(`select bool_and(has_column_privilege($1,'workspaces',c,'UPDATE')) as writable
          from unnest(array['operating_model','customer_type','team_structure','active_calendar_provider','setup_state','updated_at']) c`, [role]);
        assert.equal(acl.rows[0].writable, role !== "novalure_tenant_app", role);
      }
      assert.deepEqual(await originalProfile(), beforeInstall);
      const owner = (await db.admin.query(`select r.rolname,r.rolcanlogin,r.rolinherit,r.rolsuper,r.rolbypassrls,
        r.rolcreatedb,r.rolcreaterole,r.rolreplication,has_schema_privilege(r.oid,'public','CREATE') as schema_create,
        exists(select 1 from pg_class c where c.relowner=r.oid) as relation_owner,
        pg_has_role($1,r.oid,'MEMBER') as runtime_member
        from pg_roles r where r.rolname='crm_workspace_setup_owner'`, [db.role])).rows[0];
      assert.deepEqual(owner, { rolname: "crm_workspace_setup_owner", rolcanlogin: false, rolinherit: false, rolsuper: false,
        rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        schema_create: false, relation_owner: false, runtime_member: false });
      assert.equal((await db.admin.query("select has_function_privilege('novalure_app','crm_update_workspace_setup(uuid,uuid,jsonb,jsonb)','EXECUTE') as allowed")).rows[0].allowed, false);
      const deniedAs = async (role: string, sql: string, params: unknown[] = []) => {
        assert.ok(["novalure_tenant_app", "crm_workspace_setup_owner"].includes(role));
        const client = await db.admin.connect();
        try {
          await client.query(`begin; set local role ${role}`);
          await assert.rejects(client.query(sql, params), { code: "42501" });
        } finally { await client.query("rollback"); client.release(); }
      };
      await deniedAs("novalure_tenant_app", "select id from workspaces where id=$1 for no key update", [workspaceId]);
      await deniedAs("novalure_tenant_app", "update workspaces set team_structure='small_team' where id=$1", [workspaceId]);
      for (const [table, column] of [["auth_identities", "password_hash"], ["auth_identities", "mfa_secret_ciphertext"], ["auth_sessions", "token_hash"], ["workspace_users", "password_hash"]]) {
        await deniedAs("crm_workspace_setup_owner", `select ${column} from ${table} limit 1`);
      }
      const heldInstaller = async (mutation: string, bootstrap = false) => {
        const client = await db.admin.connect();
        try {
          await client.query("begin");
          if (mutation) await client.query(mutation);
          if (!bootstrap) await client.query("grant create on schema public to crm_workspace_setup_owner; set local role crm_workspace_setup_owner");
          await assert.rejects(client.query(bootstrap ? ownerSql : runtimeSql), { code: "42501", message: bootstrap ? "WORKSPACE_SETUP_BOOTSTRAP_BOUNDARY" : "WORKSPACE_SETUP_INSTALLER_BOUNDARY" });
        } finally { await client.query("rollback"); client.release(); }
      };
      await heldInstaller("", true); // A matching name is not authority to adopt a role.
      for (const mutation of [
        "alter role crm_workspace_setup_owner inherit",
        "grant select(password_hash) on auth_identities to crm_workspace_setup_owner",
        "grant update(role) on workspace_users to crm_workspace_setup_owner",
        "grant select(id) on auth_sessions to crm_workspace_setup_owner with grant option",
        "revoke update(last_seen_at) on auth_sessions from crm_workspace_setup_owner",
      ]) await heldInstaller(mutation);
      assert.deepEqual(await originalProfile(), beforeInstall);
      assert.equal((await callLock()).length, 1);
    });

    await t.test("the SQL membership ceiling matches settings capabilities and excludes assistant", async () => {
      const before = await saved(), audits = await setupAuditCount();
      try {
        for (const productRole of productRoles) {
          await db.admin.query("update workspace_users set role='agent',product_role=$2 where id=$1", [membership, productRole]);
          if (hasProductCapability(productRole, "settings:manage")) assert.equal((await callLock()).length, 1, productRole);
          else await assert.rejects(callLock(), { code: "42501" }, productRole);
        }
        await db.admin.query("update workspace_users set role='assistant',product_role='workspace_admin' where id=$1", [membership]);
        await assert.rejects(callLock(), { code: "42501" });
      } finally { await db.admin.query("update workspace_users set role='admin',product_role='workspace_admin' where id=$1", [membership]); }
      assert.deepEqual(await saved(), before);
      assert.equal(await setupAuditCount(), audits);
    });

    await t.test("SQL CAS, value and internal-role guards reject effects independently of JSON authority claims", async () => {
      const before = await saved(), audits = await setupAuditCount();
      const expected = { activeCalendarProvider: before.active_calendar_provider, customerType: before.customer_type,
        operatingModel: before.operating_model, setupState: before.setup_state, teamStructure: before.team_structure };
      const next = { ...expected, setupState: {}, teamStructure: "small_team" };
      const update = (prior: unknown, desired: unknown) => withTenantTransaction({ actorId: membership, workspaceId }, tx =>
        tx.query("select * from public.crm_update_workspace_setup($1::uuid,$2::uuid,$3::jsonb,$4::jsonb)", [authSessionId, fixture.authIdentityId, JSON.stringify(prior), JSON.stringify(desired)]));
      await assert.rejects(update({ ...expected, teamStructure: "SYNTHETIC stale" }, next), { code: "40001" });
      for (const desired of [{ ...next, teamStructure: null }, { ...next, teamStructure: "INVALID" },
        { ...next, actorId: fixture.userId, productRole: "platform_admin" }, { ...next, setupState: [] }]) {
        await assert.rejects(update(expected, desired), { code: "22023" });
      }
      for (const field of ["customerType", "operatingModel"]) {
        await assert.rejects(update(expected, { ...next, [field]: "novalure_internal" }), { code: "42501" });
      }
      assert.deepEqual(await saved(), before);
      assert.equal(await setupAuditCount(), audits);
    });

    await t.test("missing, foreign, expired, revoked and unverified sessions cannot lock or write", async () => {
      const before = await saved(), audits = await setupAuditCount();
      for (const [sessionId, identityId, actorId, tenantId] of [
        [null, fixture.authIdentityId, membership, workspaceId], [authSessionId, null, membership, workspaceId],
        [randomUUID(), fixture.authIdentityId, membership, workspaceId], [authSessionId, randomUUID(), membership, workspaceId],
        [authSessionId, fixture.authIdentityId, fixture.userId, workspaceId], [authSessionId, fixture.authIdentityId, membership, fixture.workspaceId],
      ] as const) await assert.rejects(callLock(sessionId, identityId, actorId!, tenantId!), { code: "42501" });
      const id = randomUUID();
      await db.admin.query("insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at) values($1,$2,$3,$4,$5,now(),now()+interval '1 hour')", [id, createHash("sha256").update(randomBytes(32)).digest("hex"), fixture.authIdentityId, membership, workspaceId]);
      for (const set of ["created_at=now()-interval '1 hour',expires_at=now()-interval '1 second'", "expires_at=now()+interval '1 hour',revoked_at=now(),revoked_reason='SYNTHETIC revoked'", "revoked_at=null,revoked_reason=null,mfa_verified_at=null"]) {
        await db.admin.query(`update auth_sessions set ${set} where id=$1`, [id]);
        await assert.rejects(callLock(id), { code: "42501" });
      }
      await db.admin.query("update auth_identities set credential_state='disabled',disabled_at=now() where id=$1", [fixture.authIdentityId]);
      try { await assert.rejects(callLock(), { code: "42501" }); }
      finally { await db.admin.query("update auth_identities set credential_state='active',disabled_at=null where id=$1", [fixture.authIdentityId]); }
      await db.admin.query("update workspace_users set product_role='customer_owner' where id=$1", [fixture.userId]);
      try { await assert.rejects(callLock(), { code: "42501" }); }
      finally { await db.admin.query("update workspace_users set product_role='novalureAdmin' where id=$1", [fixture.userId]); }
      await db.admin.query("update workspace_users set status='suspended' where id=$1", [membership]);
      try { await assert.rejects(callLock(), { code: "42501" }); }
      finally { await db.admin.query("update workspace_users set status='active' where id=$1", [membership]); }
      assert.deepEqual(await saved(), before);
      assert.equal(await setupAuditCount(), audits);
    });

    await t.test("workspace summaries count active projects in each membership scope", async () => {
      await db.admin.query("insert into projects(id,workspace_id,name,type,status) values($1,$2,'SYNTHETIC archived','Bauträger','Archiviert')", [archivedProjectId, workspaceId]);
      const hiddenWorkspace = randomUUID();
      await db.admin.query("insert into workspaces(id,name,operating_model) values($1,'SYNTHETIC unrelated','managed_by_novalure')", [hiddenWorkspace]);
      await db.admin.query("insert into projects(workspace_id,name,type,status) values($1,'SYNTHETIC hidden','Bauträger','Aktiv')", [hiddenWorkspace]);
      const response = await GET(new Request(origin + "/api/workspaces", { headers: { cookie: "novalure_session=" + cookie } }));
      assert.equal(response.status, 200, await response.clone().text());
      const payload = await response.json();
      assert.equal(payload.workspaces.find((item: { id: string }) => item.id === workspaceId).activeProjects, 1);
      assert.equal(payload.workspaces.find((item: { id: string }) => item.id === fixture.workspaceId).activeProjects, 1);
      assert.equal(payload.workspaces.some((item: { id: string }) => item.id === hiddenWorkspace), false);
    });

    await t.test("scoped admin cookie updates the target workspace and writes the matching RLS audit", async () => {
      const response = await PATCH(request(path, "PATCH", { setupState: { enabledModules: { newsletter: true, tasks: true }, syntheticMarker: "persisted" } }));
      assert.equal(response.status, 200, await response.clone().text());
      const result = await response.json();
      assert.equal(result.persisted, true);
      assert.equal(result.workspace.id, workspaceId);
      const state = await saved();
      assert.equal(state.setup_state.syntheticMarker, "persisted");
      assert.equal(state.setup_state.enabledModules.newsletter, true);
      assert.equal(state.setup_state.updatedByUserId, membership);
      assert.equal(state.operating_model, "managed_by_novalure");
      assert.equal(state.active_calendar_provider, "none");
      const audits = (await db.admin.query("select actor_user_id,before,after from audit_logs where workspace_id=$1 and action='workspace.setup_updated'", [workspaceId])).rows;
      assert.equal(audits.length, 1);
      assert.equal(audits[0].actor_user_id, membership);
      assert.equal(audits[0].before.setupState.syntheticMarker, undefined);
      assert.equal(audits[0].after.setupState.syntheticMarker, "persisted");
      assert.deepEqual((await db.admin.query("select setup_state from workspaces where id=$1", [fixture.workspaceId])).rows[0], originBefore);
    });

    await t.test("audit failure rolls back the settings and returns a safe JSON failure", async () => {
      const before = await saved();
      // Synthetic fault injection adds a rejection; it never disables audit/RLS.
      await db.admin.query("create function synthetic_reject_workspace_settings_audit() returns trigger language plpgsql as $$ begin if new.action='workspace.setup_updated' then raise exception 'SYNTHETIC audit unavailable'; end if; return new; end $$; create trigger synthetic_workspace_settings_audit before insert on audit_logs for each row execute function synthetic_reject_workspace_settings_audit()");
      try {
        for (const input of [
          { setupState: { syntheticMarker: "must roll back" } },
          { activeCalendarProvider: "google", workspaceSetupChange: { field: "activeCalendarProvider", expectedValue: before.active_calendar_provider } },
        ]) {
          const response = await PATCH(request(path, "PATCH", input));
          assert.equal(response.status, 503);
          assert.doesNotMatch(await response.text(), /SYNTHETIC audit unavailable|audit_logs/);
          assert.deepEqual(await saved(), before);
          assert.equal(Number((await db.admin.query("select count(*) from audit_logs where workspace_id=$1 and action='workspace.setup_updated'", [workspaceId])).rows[0].count), 1);
        }
      } finally {
        await db.admin.query("drop trigger synthetic_workspace_settings_audit on audit_logs; drop function synthetic_reject_workspace_settings_audit()");
      }
    });

    await t.test("concurrent field changes preserve each other and stale or invalid changes do not write", async () => {
      const before = await saved();
      const [calendar, team] = await Promise.all([
        PATCH(request(path, "PATCH", {
          activeCalendarProvider: "google",
          teamStructure: "no_sales_team",
          setupState: { syntheticMarker: "must not change" },
          workspaceSetupChange: { field: "activeCalendarProvider", expectedValue: before.active_calendar_provider },
        })),
        PATCH(request(path, "PATCH", {
          teamStructure: "project_sales_available",
          workspaceSetupChange: { field: "teamStructure", expectedValue: before.team_structure },
        })),
      ]);
      assert.equal(calendar.status, 200, await calendar.clone().text());
      assert.equal(team.status, 200, await team.clone().text());
      const state = await saved();
      assert.equal(state.active_calendar_provider, "google");
      assert.equal(state.team_structure, "project_sales_available");
      assert.equal(state.setup_state.syntheticMarker, "persisted");
      const stale = await PATCH(request(path, "PATCH", {
        activeCalendarProvider: "microsoft",
        workspaceSetupChange: { field: "activeCalendarProvider", expectedValue: before.active_calendar_provider },
      }));
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).code, "WORKSPACE_SETUP_CONFLICT");
      const invalid = await PATCH(request(path, "PATCH", {
        activeCalendarProvider: "microsoft",
        workspaceSetupChange: { field: "activeCalendarProvider" },
      }));
      assert.equal(invalid.status, 400);
      assert.deepEqual(await saved(), state);
      const audits = (await db.admin.query("select before,after from audit_logs where workspace_id=$1 and action='workspace.setup_updated'", [workspaceId])).rows;
      assert.equal(audits.length, 3);
      const calendarAudit = audits.find(audit => audit.before.activeCalendarProvider !== audit.after.activeCalendarProvider);
      const teamAudit = audits.find(audit => audit.before.teamStructure !== audit.after.teamStructure);
      assert.equal(calendarAudit.before.activeCalendarProvider, before.active_calendar_provider);
      assert.equal(calendarAudit.after.activeCalendarProvider, "google");
      assert.equal(teamAudit.before.teamStructure, before.team_structure);
      assert.equal(teamAudit.after.teamStructure, "project_sales_available");
      assert.deepEqual((await db.admin.query("select setup_state from workspaces where id=$1", [fixture.workspaceId])).rows[0], originBefore);
    });

    await t.test("direct target login persists settings with the target actor and server attribution", async () => {
      const directCookie = "v2." + randomBytes(32).toString("base64url");
      await db.admin.query("insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at) values($1,$2,$3,$4,$5,now(),now()+interval '1 hour')", [randomUUID(), createHash("sha256").update(directCookie).digest("hex"), fixture.authIdentityId, membership, workspaceId]);
      const response = await PATCH(request("/api/workspaces", "PATCH", {
        setupState: { syntheticDirect: true, updatedByUserId: fixture.userId, lastConfiguredAt: "FORGED" },
      }, directCookie));
      assert.equal(response.status, 200, await response.clone().text());
      const result = await response.json();
      assert.equal(result.workspace.id, workspaceId);
      assert.equal(result.workspace.setupState.syntheticDirect, true);
      assert.equal(result.workspace.setupState.updatedByUserId, membership);
      assert.match(result.workspace.setupState.lastConfiguredAt, /^\d{4}-\d\d-\d\dT.*Z$/);
      assert.equal(result.workspace.setupState.syntheticMarker, "persisted");
      assert.equal(await setupAuditCount(), 4);
      const readback = await GET(new Request(origin + "/api/workspaces", { headers: { cookie: "novalure_session=" + directCookie } }));
      assert.equal(readback.status, 200);
      const target = (await readback.json()).workspaces.find((item: { id: string }) => item.id === workspaceId);
      assert.equal(target.setupState.syntheticDirect, true);
      assert.equal(target.teamStructure, "project_sales_available");
      const before = await saved();
      const foreign = await PATCH(request(`/api/workspaces?workspaceId=${fixture.workspaceId}`, "PATCH", { teamStructure: "small_team" }, directCookie));
      assert.equal(foreign.status, 403);
      assert.deepEqual(await saved(), before);
      assert.deepEqual((await db.admin.query("select setup_state from workspaces where id=$1", [fixture.workspaceId])).rows[0], originBefore);
      assert.equal(await setupAuditCount(), 4);
    });

    await t.test("current viewer membership cannot change settings through an existing internal cookie", async () => {
      const before = await saved();
      await db.admin.query("update workspace_users set role='assistant',product_role='viewer' where id=$1", [membership]);
      const response = await PATCH(request(path, "PATCH", { setupState: { syntheticMarker: "forbidden" } }));
      assert.equal(response.status, 403);
      assert.deepEqual(await saved(), before);
    });

    await t.test("project-restricted membership summaries count only readable projects", async () => {
      await db.admin.query("insert into projects(workspace_id,name,type,status) values($1,'SYNTHETIC unauthorized active project','Bauträger','Aktiv')", [workspaceId]);
      await db.admin.query("insert into project_pipeline_permissions(workspace_id,project_id,user_id,can_read,can_edit_deals) values($1,$2,$4,true,false),($1,$3,$4,true,false)", [workspaceId, created.project.id, archivedProjectId, membership]);
      assert.equal(Number((await db.admin.query("select count(*) from projects where workspace_id=$1 and status<>'Archiviert'", [workspaceId])).rows[0].count), 2);
      const response = await GET(new Request(origin + "/api/workspaces", { headers: { cookie: "novalure_session=" + cookie } }));
      assert.equal(response.status, 200, await response.clone().text());
      const payload = await response.json();
      assert.equal(payload.workspaces.find((item: { id: string }) => item.id === workspaceId).activeProjects, 1);

      const coreResponse = await getCrmCore(new Request(`${origin}/api/crm/core?workspaceId=${workspaceId}`, { headers: { cookie: "novalure_session=" + cookie } }));
      assert.equal(coreResponse.status, 200, await coreResponse.clone().text());
      const core = await coreResponse.json();
      assert.equal(core.moduleSources.projects, "database");
      assert.deepEqual(core.data.projects.map((project: { id: string }) => project.id).sort(), [archivedProjectId, created.project.id].sort());
      assert.equal(countActiveWorkspaceProjects(core.data.projects, workspaceId), 1);
    });
  } finally {
    await closeLocalTestPool();
    await db.stop();
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
});
