import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";


// Reuses the named synthetic fixture only. No DATABASE_URL, new cluster,
// production data, provider calls, permanent rights or schema are involved.
// Synthetic decision rows, temporary table/RLS leases and SET SESSION
// AUTHORIZATION do not prove MFA/OIDC or production privilege qualification.
const require = createRequire(import.meta.url);
const { Client } = require("pg");
const pgCtl = require("@embedded-postgres/windows-x64").pg_ctl;
const directory = path.resolve(".npm-cache/qa/sales-pg-Yq1OVO");
const port = 15439;
const options = { host: "127.0.0.1", port, user: "qa_admin", database: "neondb", connectionTimeoutMillis: 4000 };
const sql = name => readFile(`migrations/staged/studio_secretariat_booking_organizer_${name}.sql`, "utf8");
const stage = name => readFile(`migrations/staged/studio_secretariat_booking_${name}.sql`, "utf8");
const command = args => execFileSync(pgCtl, args, { stdio: "ignore", windowsHide: true });
const hex = () => createHash("sha256").update(randomUUID()).digest("hex");
const key = () => generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64url");
let started = false, client, concurrent;
try {
  command(["-D", directory, "-l", path.join(directory, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-t", "15", "-w", "start"]);
  started = true;
  client = new Client(options); concurrent = new Client(options);
  await client.connect(); await concurrent.connect();
  const baseline = (await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl) order by c.relname) profile
    from pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,'public.workspace_module_settings'::regclass,
      'public.booking_publications'::regclass,'public.booking_publication_assignments'::regclass,'public.booking_calendar_connections'::regclass,
      'public.booking_channel_sessions'::regclass,'public.booking_channel_rate_buckets'::regclass)`)).rows[0].profile;
  const existingFunctions = (await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by p.oid`)).rows;
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)') is null missing")).rows[0].missing,true,"gate must not preexist");
  await client.query("begin");
  // This older retained fixture predates the current staged column. Add only
  // its schema equivalent for this transaction; do not claim a full migration.
  const revisionColumn = (await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_pilot_grants'::regclass and attname='publication_revision' and not attisdropped) present")).rows[0].present;
  if (!revisionColumn) await client.query("alter table public.crm_secretariat_booking_pilot_grants add column publication_revision bigint not null default 1 check(publication_revision between 1 and 9007199254740991)");
  const sourceCandidate = await readFile("migrations/staged/studio_secretariat_booking_executor_source.sql","utf8");
  const sourceBody = sourceCandidate.match(/as \$fn\$([\s\S]*?)\$fn\$/i)?.[1];
  assert.ok(sourceBody,"Source body must be identifiable");
  const installedSource = (await client.query("select prosrc from pg_proc where oid='public.crm_secretariat_booking_executor_source(uuid,text,uuid)'::regprocedure")).rows[0].prosrc;
  const normal = value => value.trim().replace(/\s+/g," ");
  assert.equal(normal(installedSource),normal(sourceBody),"Existing Source function must match current staged source");
  const original = (await client.query(`select g.id grant_id,g.principal_id,g.source_grant_id,g.organizer_id,g.workspace_id,g.actor_user_id,g.publication_id,g.appointment_type_id,g.connection_id,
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
  const foreignGrant = randomUUID(), foreignDecision = randomUUID();
  await copy("crm_secretariat_booking_pilot_grants", grant, {id:foreignGrant,project_id:randomUUID(),decision_id:foreignDecision,delegation_public_key:key()});
  await client.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [grant,foreignGrant,foreignDecision]);
  await client.query(`update public.booking_publications set enabled=true,config=jsonb_set(config,'{channels}',coalesce(config->'channels','{}'::jsonb)||'{"chat":true}'::jsonb,true) where id=$1`,[original.publication_id]);
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await sql("scope"));
  await client.query("reset role");
  await client.query(await sql("gate"));
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await stage("executor_organizer"));
  await client.query(await stage("session_status"));
  await client.query("reset role");
  await client.query(await stage("session_issuer_rights"));
  const sessionId=randomUUID(), operationId=randomUUID(), tokenHash=hex(), nonce=randomUUID(), rateHash=hex();
  const request = JSON.stringify({action:'session',body:{operationId,sessionId,tokenHash}});
  const requestHash=createHash('sha256').update(request,'utf8').digest('hex');
  const expires=new Date(Date.now()+60_000).toISOString();
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.secretariat_verified_ip_hash',$3,true)",[original.workspace_id,original.actor_user_id,rateHash]);
  await client.query("set local role crm_website_sales_metadata_owner");
  const denied=async (statement,values=[]) => {
    await client.query('savepoint denied_case');
    await assert.rejects(client.query(statement,values),e=>e.code==='42501');
    await client.query('rollback to savepoint denied_case');
  };
  assert.equal((await client.query('select count(*)::int n from booking_publications where id=$1',[original.publication_id])).rows[0].n,1);
  assert.equal((await client.query('select count(*)::int n from booking_publications where id=$1',[randomUUID()])).rows[0].n,0);
  await denied('select owner_id from booking_publications where id=$1',[original.publication_id]);
  await denied('update booking_publications set id=id where id=$1',[original.publication_id]);
  await denied('update booking_publications set enabled=false where id=$1',[original.publication_id]);
  await denied('delete from booking_channel_rate_buckets where publication_id=$1',[original.publication_id]);
  await denied(`insert into booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts) values($1,$2,'session',clock_timestamp(),1)`,[original.publication_id,hex()]);
  await client.query(`insert into booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts) values($1,$2,'session',clock_timestamp(),1)`,[original.publication_id,rateHash]);
  await denied(`update booking_channel_rate_buckets set attempts=0 where publication_id=$1 and ip_hash=$2 and kind='session'`,[original.publication_id,rateHash]);
  await denied(`update booking_channel_rate_buckets set window_started_at=clock_timestamp(),attempts=1 where publication_id=$1 and ip_hash=$2 and kind='session'`,[original.publication_id,rateHash]);
  await client.query(`update booking_channel_rate_buckets set attempts=attempts+1 where publication_id=$1 and ip_hash=$2 and kind='session'`,[original.publication_id,rateHash]);
  await client.query('insert into crm_secretariat_booking_transport_nonces(grant_id,nonce,decision_hash,request_hash,expires_at) values($1,$2,$3,$4,$5)',[grant,nonce,original.decision_hash,requestHash,expires]);
  const relation=JSON.stringify({source:'secretariat_pilot',sourceId:grant,operationId});
  const insert=`insert into booking_channel_sessions(id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,token_hash,ip_hash,origin,channel,language,binding_id,relation,expires_at)
    values($1,$2,$3,$4,$5,1,$6,$7,'trusted:chat','chat','en',$8,$9::jsonb,$10::timestamptz)`;
  const row=[sessionId,original.workspace_id,original.organizer_id,original.publication_id,original.appointment_type_id,tokenHash,rateHash,grant,relation,expires];
  await denied(insert,[randomUUID(),...row.slice(1)]);
  await denied(insert,[...row.slice(0,5),hex(),...row.slice(6)]);
  await client.query(insert,row);
  await denied('delete from booking_channel_sessions where id=$1',[sessionId]);
  await client.query('reset role');
  await client.query('reset session authorization');
  const other=(await client.query(`update booking_channel_rate_buckets set attempts=0 where publication_id=$1 and ip_hash=$2 and kind='session' returning attempts`,[original.publication_id,rateHash])).rows[0];
  assert.equal(other.attempts,0);
  assert.deepEqual((await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p where p.oid=any($1::oid[]) order by p.oid`,[existingFunctions.map(x=>x.oid)])).rows,existingFunctions);
  await client.query('rollback');
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_budget_guard()') is null missing")).rows[0].missing,true);
  assert.equal((await client.query('select exists(select 1 from booking_channel_sessions where id=$1) survives',[sessionId])).rows[0].survives,false);
  console.log('PASS: isolated issuer rights, scoped rows, insert request binding, budget guard, DELETE denial, one non-META caller and rollback; no production/OIDC/provider evidence');
} finally {
  if (concurrent) { try { await concurrent.query('rollback'); } catch {} await concurrent.end().catch(()=>{}); }
  if (client) { try { await client.query('rollback'); } catch {} await client.end().catch(()=>{}); }
  if (started) command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
