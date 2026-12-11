import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

// Reuses the named synthetic fixture only. No DATABASE_URL, new cluster,
// production data, provider calls, permanent rights or schema are involved.
// Synthetic decision rows and SET SESSION AUTHORIZATION do not prove MFA/OIDC.
const require = createRequire(import.meta.url);
const { Client } = require("pg");
const pgCtl = require("@embedded-postgres/windows-x64").pg_ctl;
const directory = path.resolve(".npm-cache/qa/sales-pg-Yq1OVO");
const port = 15439;
const options = { host: "127.0.0.1", port, user: "qa_admin", database: "neondb", connectionTimeoutMillis: 4000 };
const sql = name => readFile(`migrations/staged/studio_secretariat_booking_organizer_${name}.sql`, "utf8");
const command = args => execFileSync(pgCtl, args, { stdio: "ignore", windowsHide: true });
const hex = () => createHash("sha256").update(randomUUID()).digest("hex");
const key = () => generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64url");
let started = false, client, concurrent;
try {
  command(["-D", directory, "-l", path.join(directory, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-t", "15", "-w", "start"]);
  started = true;
  client = new Client(options); concurrent = new Client(options);
  await client.connect(); await concurrent.connect();
  const baseline = (await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl,
      (select jsonb_agg(jsonb_build_array(a.attname,a.attacl) order by a.attnum) from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)) order by c.relname) profile
    from pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,'public.workspace_module_settings'::regclass)`)).rows[0].profile;
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)') is null missing")).rows[0].missing,true,"gate must not preexist");
  await client.query("begin");
  const original = (await client.query(`select g.id grant_id,g.principal_id,g.source_grant_id,g.organizer_id,g.workspace_id,g.actor_user_id,
    d.id delegation_id,dec.decision_hash, u.auth_identity_id
    from crm_secretariat_booking_pilot_grants g
    join crm_secretariat_booking_owner_decisions dec on dec.grant_id=g.id and dec.decision_id=g.decision_id
    join crm_studio_source_grants s on s.id=g.source_grant_id and s.principal_kind='STUDIO_SERVICE'
    join crm_studio_service_delegations d on d.id=s.studio_delegation_id and d.effect_authority_class='STUDIO_READ'
    join crm_studio_source_receipts r on r.workspace_id=g.workspace_id and r.operation_id=g.original_operation_id and r.synthetic_test
    join workspace_users u on u.id=g.organizer_id and u.workspace_id=g.workspace_id and u.status='active'
    join auth_identities i on i.id=u.auth_identity_id and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null
    join workspace_module_settings m on m.workspace_id=u.workspace_id and m.module_key='calendar' and m.enabled
    where u.product_role='platform_admin' and g.appointment_kind='teams' limit 1`)).rows[0];
  assert.ok(original, "Synthetic predecessor fixture required");
  const principal = randomUUID(), delegation = randomUUID(), source = randomUUID(), grant = randomUUID(), decision = randomUUID();
  // The predecessor is expired and immutable. Rotate it transactionally, and
  // insert a fresh synthetic chain without disabling protection triggers.
  await client.query("update crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 and revoked_at is null", [original.principal_id]);
  const copy = async (table, oldId, changes) => {
    await client.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},to_jsonb(x)||$2::jsonb)).* from public.${table} x where id=$1`, [oldId, JSON.stringify(changes)]);
  };
  const start = new Date(Date.now() - 10_000).toISOString(), end = new Date(Date.now() + 300_000).toISOString();
  await copy("crm_studio_service_principals", original.principal_id, {id:principal,revoked_at:null,disabled:false,kill_switch_active:false,not_before:start,expires_at:end});
  await copy("crm_studio_service_delegations", original.delegation_id, {id:delegation,workload_id:principal,revoked_at:null,disabled:false,not_before:start,expires_at:end});
  await copy("crm_studio_source_grants", original.source_grant_id, {id:source,workload_id:principal,studio_delegation_id:delegation,credential_hash:hex(),revoked_at:null,expires_at:end,owner_test_expires_at:end});
  await copy("crm_secretariat_booking_pilot_grants", original.grant_id, {id:grant,principal_id:principal,source_grant_id:source,decision_id:decision,delegation_public_key:key(),revoked_at:null,not_before:start,expires_at:end});
  await client.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [original.grant_id,grant,decision]);
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await sql("scope"));
  await client.query("reset role");
  await client.query(await sql("gate"));
  const bodyHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const scopeHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const gate = "public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)";
  const scope = "public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)";
  for (const fn of [gate, scope]) for (const role of ["novalure_app","novalure_tenant_app","novalure_secretariat_booking_executor"])
    assert.equal((await client.query("select has_function_privilege($1,$2::regprocedure,'execute') allowed", [role,fn])).rows[0].allowed, false, `${role}: direct EXECUTE denied`);
  for (const fn of [gate, scope])
    assert.equal((await client.query("select exists(select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') allowed", [fn])).rows[0].allowed,false,"PUBLIC EXECUTE denied");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(`create function public.synthetic_test_organizer_gate(uuid,uuid,text,uuid) returns boolean language sql volatile security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_booking_organizer_gate($1,$2,$3,$4)'`);
  await client.query("revoke all on function public.synthetic_test_organizer_gate(uuid,uuid,text,uuid) from public");
  await client.query("grant execute on function public.synthetic_test_organizer_gate(uuid,uuid,text,uuid) to novalure_secretariat_booking_executor");
  await client.query("reset role");
  await client.query("revoke create on schema public from crm_website_sales_metadata_owner");
  await client.query("revoke crm_website_sales_metadata_owner from neondb_owner granted by current_user");
  await client.query("reset session authorization");
  const activation = (await client.query("select database_project,database_branch from public.crm_studio_source_activation")).rows[0];
  assert.ok(activation);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)", [activation.database_project,activation.database_branch,original.workspace_id,original.actor_user_id]);
  for (const fn of ["crm_secretariat_booking_organizer_gate","crm_secretariat_booking_organizer_scope"]) {
    await client.query("savepoint direct_call");
    await assert.rejects(client.query(`select public.${fn}($1,$2,$3,$4)`,[principal,grant,original.decision_hash,original.organizer_id]),e=>e.code==="42501","direct executor call denied");
    await client.query("rollback to savepoint direct_call");
  }
  const invoke = async (p=principal,g=grant,h=original.decision_hash,o=original.organizer_id) => (await client.query("select public.synthetic_test_organizer_gate($1,$2,$3,$4) accepted",[p,g,h,o])).rows[0].accepted;
  await client.query("savepoint rls_case");
  await client.query("reset session authorization");
  await client.query("alter table public.workspace_module_settings enable row level security");
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await invoke(),false,"unexpected RLS fails closed");
  await client.query("reset session authorization");
  await client.query("rollback to savepoint rls_case");
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await invoke(),true,"matching synthetic Source and organizer");
  assert.equal(await invoke(principal,grant,original.decision_hash,randomUUID()),false,"different organizer denied");
  assert.equal(await invoke(randomUUID()),false,"different principal denied");
  await client.query("select set_config('app.tenant_id',$1,true)",[randomUUID()]);
  assert.equal(await invoke(),false,"foreign tenant denied");
  await client.query("select set_config('app.tenant_id',$1,true)",[original.workspace_id]);
  await concurrent.query("begin"); await concurrent.query("set local lock_timeout='250ms'");
  for (const [table,column,id] of [["workspace_users","id",original.organizer_id],["auth_identities","id",original.auth_identity_id],["workspace_module_settings","workspace_id",original.workspace_id]]) {
    await concurrent.query("savepoint target_lock");
    const calendarOnly = table === "workspace_module_settings" ? " and module_key='calendar'" : "";
    await assert.rejects(concurrent.query(`update public.${table} set ${column}=${column} where ${column}=$1${calendarOnly}`,[id]), e => e.code === "55P03", `${table} target locked`);
    await concurrent.query("rollback to savepoint target_lock");
  }
  await concurrent.query("savepoint ddl_lock");
  await assert.rejects(concurrent.query("alter table public.workspace_module_settings enable row level security"),e=>e.code==="55P03","DDL held by gate");
  await concurrent.query("rollback");
  await client.query("reset session authorization");
  await client.query("update crm_secretariat_booking_pilot_grants set revoked_at=clock_timestamp() where id=$1",[grant]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await invoke(),false,"revoked authority denied");
  await client.query("reset session authorization");
  await client.query("rollback");
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)') is null missing")).rows[0].missing,true,"rollback removes test function");
  assert.deepEqual((await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl,
      (select jsonb_agg(jsonb_build_array(a.attname,a.attacl) order by a.attnum) from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)) order by c.relname) profile
    from pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,'public.workspace_module_settings'::regclass)`)).rows[0].profile,baseline,"rollback restores target owner, ACL and RLS");
  console.log(`PASS: synthetic organizer gate scope, ACL, row/DDL locks and revocation; gate body sha256=${bodyHash}; scope body sha256=${scopeHash}; no real OIDC/MFA/provider proof`);
} finally {
  if (concurrent) { try { await concurrent.query("rollback"); } catch {} await concurrent.end().catch(()=>{}); }
  if (client) { try { await client.query("rollback"); } catch {} await client.end().catch(()=>{}); }
  if (started) command(["-D",directory,"-m","fast","-t","15","-w","stop"]);
}
