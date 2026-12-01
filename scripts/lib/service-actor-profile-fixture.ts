import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PoolClient } from "pg";
import { startDesignCIntegrationDatabase } from "./design-c-integration-fixture.mjs";
import { LocalSalesPool } from "./local-sales-db.mjs";
import { hashPassword } from "../../src/lib/auth/passwords";
import { CRM_MACHINE_WORKSPACE_ID } from "../../src/lib/crm-machine-auth";
import { registerWebsiteSalesMachineAccess, type WebsiteSalesMachineRegistration, type WebsiteSalesRegistrationOptions } from "../../src/lib/website-sales-machine-registration";

const META = "crm_website_sales_metadata_owner", PURPOSE = "crm_website_sales_service_identity_owner";
const PRIVATE = ["crm_website_sales_machine_workloads", "crm_website_sales_machine_grants", "crm_website_sales_machine_events"];
// Relevant composition from the qualified149/150 owner installer. No provider,
// production target, source admission, historical ledger count or secret is copied.
const COLUMNS: [string, string[], string[]][] = [
  ["workspaces", ["id", "operating_model"], ["id"]],
  ["workspace_users", ["id", "workspace_id", "status", "role", "product_role"], ["id"]],
  ["project_pipeline_permissions", ["workspace_id", "project_id", "user_id", "can_read", "can_edit_deals"], ["id"]],
  ["projects", ["id", "workspace_id", "division", "data_classification", "data_purpose"], []],
  ["organizations", ["id", "workspace_id", "project_id", "data_classification", "data_purpose"], []],
  ["crm_company_locations", ["id", "workspace_id", "project_id", "company_id"], []],
];
const FUNCTIONS = ["crm_website_sales_registration_immutable()", "crm_website_sales_machine_event_binding()",
  "crm_authenticate_website_sales_workload(text,text,text,text,text,uuid,text)", "crm_lock_website_sales_machine_grant(uuid,uuid)"];
const sql = (name: string) => readFile(`migrations/staged/${name}.sql`, "utf8");
const edges = async (c: PoolClient, role: string) => (await c.query("select roleid,member,grantor,admin_option,inherit_option,set_option from pg_auth_members where roleid=$1::regrole order by member,grantor", [role])).rows;

/** Only this existing disposable loopback fixture is accepted. This is neither
 * a production installer nor a production114/123/Core/Task/Settings attestation. */
export async function startServiceActorProfileFixture(options: Readonly<{ serviceProjectWrite?: boolean }> = {}) {
  for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) assert.equal(process.env[key], undefined, "Synthetic loopback test only");
  const db = await startDesignCIntegrationDatabase({ accountLanguagePreference: true, bookingSetup: true, currentBrowser: true, websiteSalesBrowser: true });
  const owner = new LocalSalesPool({ host: "127.0.0.1", port: db.port, database: "neondb", user: "neondb_owner", max: 4 });
  let stopping: Promise<void> | undefined;
  try {
    // Root's shared fixture hook must apply the exact auth-only source after056.
    // Never reapply it, mirror its columns, or recover with a fixture-only GRANT.
    assert.equal((await owner.query("select exists(select 1 from pg_attribute where attrelid='auth_identities'::regclass and attname='identity_purpose' and not attisdropped) as installed")).rows[0].installed, true);
    const initialOwner = (await owner.query("select current_user,session_user,rolsuper,rolcreaterole from pg_roles where rolname=current_user")).rows[0];
    assert.deepEqual(initialOwner, { current_user: "neondb_owner", session_user: "neondb_owner", rolsuper: false, rolcreaterole: true });
    const c = await owner.connect();
    try {
      await c.query("begin");
      await c.query("set local createrole_self_grant=''");
      await c.query(`create role ${META} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication`);
      const original = await edges(c, META);
      // The PG17 bootstrap-granted creator ADMIN edge stays untouched.
      // Open a separate self-granted SET-only edge, then revoke only that edge.
      await c.query(`grant ${META} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await c.query(`grant usage,create on schema public to ${META}`);
      for (const [table, reads, updates] of COLUMNS) {
        if (reads.length) await c.query(`grant select(${reads.join(",")}) on public.${table} to ${META}`);
        if (updates.length) await c.query(`grant update(${updates.join(",")}) on public.${table} to ${META}`);
      }
      for (const table of PRIVATE) await c.query(`alter policy website_sales_registration_owner on public.${table} to ${META}`);
      for (const [table] of COLUMNS) await c.query(`alter policy website_sales_owner_scope on public.${table} to ${META}`);
      for (const table of ["workspaces", "workspace_users", "project_pipeline_permissions"]) await c.query(`alter policy website_sales_owner_lock on public.${table} to ${META}`);
      for (const table of PRIVATE) await c.query(`alter table public.${table} owner to ${META}`);
      for (const signature of FUNCTIONS) await c.query(`alter function public.${signature} owner to ${META}`);
      await c.query(`revoke create on schema public from ${META}`);
      await c.query(`revoke ${META} from neondb_owner granted by current_user`);
      assert.deepEqual(await edges(c, META), original, "149-style exact creator edge restored");
      await c.query("commit");
    } catch (error) { await c.query("rollback"); throw error; } finally { c.release(); }

    const workspaceId = CRM_MACHINE_WORKSPACE_ID, projectId = randomUUID(), foreignWorkspaceId = randomUUID(), foreignProjectId = randomUUID();
    await db.admin.query("insert into workspaces(id,name,operating_model,customer_type) values($1,'SYNTHETIC Service provisioner','novalure_internal','novalure_internal'),($2,'SYNTHETIC foreign scope','novalure_internal','novalure_internal') on conflict(id) do update set operating_model='novalure_internal',customer_type='novalure_internal'", [workspaceId, foreignWorkspaceId]);
    const human = async (label: string, role = "agent", productRole = "novalure_operator", ws = workspaceId) => {
      const userId = randomUUID(), email = `synthetic-${label}-${userId}@example.invalid`, password = randomBytes(32).toString("base64url");
      const row = (await db.admin.query("insert into workspace_users(id,workspace_id,name,email,role,product_role,status) values($1,$2,$3,$4,$5,$6,'active') returning auth_identity_id", [userId, ws, `SYNTHETIC ${label}`, email, role, productRole])).rows[0];
      await db.admin.query("update auth_identities set credential_state='active',password_hash=$2 where id=$1", [row.auth_identity_id, await hashPassword(password)]);
      return { userId, authIdentityId: String(row.auth_identity_id), email, password };
    };
    const operator = await human("owner", "owner", "platform_admin"), legacyActor = await human("legacy-workload"), delegatedHuman = await human("legacy-delegate", "agent", "novalure_sales");
    await db.admin.query("insert into projects(id,workspace_id,name,type,division) values($1,$2,'SYNTHETIC service project','Website','WEB_DESIGN'),($3,$4,'SYNTHETIC foreign project','Website','WEB_DESIGN')", [projectId, workspaceId, foreignProjectId, foreignWorkspaceId]);
    for (const id of [operator.userId, legacyActor.userId, delegatedHuman.userId]) await db.admin.query("insert into project_pipeline_permissions(workspace_id,project_id,user_id,can_read,can_edit_deals) values($1,$2,$3,true,true)", [workspaceId, projectId, id]);
    const companyId = randomUUID(), locationId = randomUUID();
    await db.admin.query("insert into organizations(id,workspace_id,project_id,name,type,division) values($1,$2,$3,'SYNTHETIC Service Company','Unternehmen','WEB_DESIGN')", [companyId, workspaceId, projectId]);
    await db.admin.query("insert into crm_company_locations(id,workspace_id,project_id,company_id,location_key,country_code,address,source_url,source_reference,registered_by) values($1,$2,$3,$4,repeat('a',64),'IE','1 Synthetic Street, Dublin','https://example.invalid/synthetic','SYNTHETIC no research',$5)", [locationId, workspaceId, projectId, companyId, operator.userId]);
    const pair = generateKeyPairSync("ed25519"), publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    const registration = (extra: Partial<WebsiteSalesMachineRegistration> = {}): WebsiteSalesMachineRegistration => ({
      workloadId: randomUUID(), workloadActorId: legacyActor.userId, grantId: randomUUID(), actorId: delegatedHuman.userId,
      projectId, companyId, locationId, departmentId: "SALES", agentId: "synthetic.service-purpose", taskId: randomUUID(), scopes: ["crm.website-sales.read"], publicKey,
      authorityReference: "SYNTHETIC exact service-purpose test", expiresAt: new Date(Date.now() + 3600000).toISOString(), ...extra });
    const asRole = async <T>(role: typeof META | typeof PURPOSE, callback: (client: PoolClient) => Promise<T>): Promise<T> => {
      const client = await owner.connect();
      const before = await edges(client, role);
      try {
        assert.equal(before.length, 1); assert.equal(before[0].admin_option, true); assert.equal(before[0].inherit_option, false); assert.equal(before[0].set_option, false);
        await client.query(`grant ${role} to neondb_owner with admin false,inherit false,set true granted by current_user`);
        await client.query(`set role ${role}`);
        await client.query("select set_config('app.tenant_id',$1,false)", [workspaceId]);
        return await callback(client);
      } finally {
        // A failed caller may leave its own transaction aborted. Restore only
        // this fixture connection/edge, never relax runtime roles or policies.
        await client.query("rollback"); await client.query("reset role"); await client.query("reset app.tenant_id");
        await client.query(`revoke ${role} from neondb_owner granted by current_user`);
        assert.deepEqual(await edges(client, role), before); client.release();
      }
    };
    const register = (input: WebsiteSalesMachineRegistration, options: WebsiteSalesRegistrationOptions = {}) => asRole(META, client => registerWebsiteSalesMachineAccess(client, input, options));
    const legacy = registration(); await register(legacy);
    const originalObjects = async () => (await owner.query(`select jsonb_build_object(
      'owners',(select jsonb_agg(jsonb_build_array(c.oid,c.relowner,c.relrowsecurity,c.relforcerowsecurity) order by c.oid) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'),
      'settings',(select jsonb_agg(jsonb_build_array(p.oid,p.proowner,p.proacl,pg_get_functiondef(p.oid)) order by p.oid) from pg_proc p where p.proname in('crm_lock_workspace_setup','crm_update_workspace_setup')),
      'task',(select jsonb_agg(jsonb_build_array(p.oid,p.proowner,p.proacl,pg_get_functiondef(p.oid)) order by p.oid) from pg_proc p where p.proowner=to_regrole('crm_autonomous_metadata_owner')),
      'lockAcl',(select jsonb_build_array(p.proowner,p.proacl) from pg_proc p where p.oid='crm_lock_website_sales_machine_grant(uuid,uuid)'::regprocedure)
      ) as profile`)).rows[0].profile;
    const beforeStages = await originalObjects();
    const install = await owner.connect();
    try {
      await install.query("begin"); await install.query(await sql("website_sales_service_identity_prepare"));
      const purposeEdges = await edges(install, PURPOSE), metaEdges = await edges(install, META);
      await install.query(`grant usage,create on schema public to ${PURPOSE};grant ${PURPOSE} to neondb_owner with admin false,inherit false,set true granted by current_user;set local role ${PURPOSE}`);
      await install.query(await sql("website_sales_service_identity_runtime")); await install.query("reset role");
      await install.query(`grant create on schema public to ${META};grant ${META} to neondb_owner with admin false,inherit false,set true granted by current_user;set local role ${META}`);
      await install.query(await sql("website_sales_service_identity_lock"));
      await install.query(await sql("website_sales_workload_replacement")); await install.query("reset role");
      await install.query(await sql("website_sales_service_identity_finalize"));
      if (options.serviceProjectWrite) {
        // Same isolated fixture and same original finite leases. These are the
        // exact proposed stages, not fixture-only grants or copied definitions.
        await install.query(await sql("website_sales_service_project_write_prepare"));
        await install.query(`set local role ${META}`);
        await install.query(await sql("website_sales_service_project_write_metadata")); await install.query("reset role");
        await install.query(`set local role ${PURPOSE}`);
        await install.query(await sql("website_sales_service_project_write_runtime")); await install.query("reset role");
      }
      for (const role of [META, PURPOSE]) {
        await install.query(`revoke create on schema public from ${role}`);
        await install.query(`revoke ${role} from neondb_owner granted by current_user`);
      }
      assert.deepEqual(await edges(install, PURPOSE), purposeEdges); assert.deepEqual(await edges(install, META), metaEdges);
      await install.query("commit");
    } catch (error) { await install.query("rollback"); throw error; } finally { install.release(); }
    assert.deepEqual(await originalObjects(), beforeStages, "Observed original owners/RLS/functions and existing grant-lock owner/ACL survive service staging");
    const observedCoreScope = { settingsPresent: Array.isArray(beforeStages.settings), taskPresent: Array.isArray(beforeStages.task) };
    const stop = () => stopping ??= (async () => { await owner.end(); await db.stop(); })();
    return { db, owner, workspaceId, projectId, foreignWorkspaceId, foreignProjectId, operator, legacyActor, delegatedHuman, legacy, human, pair, registration, register, asRole, originalObjects, beforeStages, observedCoreScope, stop };
  } catch (error) { await owner.end(); await db.stop(); throw error; }
}
