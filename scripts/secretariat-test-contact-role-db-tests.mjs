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
  const baseline = (await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl,
      (select jsonb_agg(jsonb_build_array(a.attname,a.attacl) order by a.attnum) from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)) order by c.relname) profile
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
  const titleColumn=(await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_pilot_grants'::regclass and attname='event_title' and not attisdropped) present")).rows[0].present;
  if(!titleColumn)await client.query("alter table public.crm_secretariat_booking_pilot_grants add column event_title text not null default 'SYNTHETIC test title' check(length(event_title) between 1 and 200 and event_title=btrim(event_title))");
  for(const [column,definition] of [['test_recipient_digest',"text not null default repeat('0',64)"],['organizer_name',"text not null default 'Synthetic Organizer'"]]) {
    const present=(await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_pilot_grants'::regclass and attname=$1 and not attisdropped) present",[column])).rows[0].present;
    if(!present)await client.query(`alter table public.crm_secretariat_booking_pilot_grants add column ${column} ${definition}`);
  }
  const validity=(await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_owner_decisions'::regclass and attname='valid_until' and not attisdropped) present")).rows[0].present;
  if(!validity)await client.query("alter table public.crm_secretariat_booking_owner_decisions add column valid_until timestamptz not null default '2000-01-01T00:00:00Z'");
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
  const principal = randomUUID(), delegation = randomUUID(), source = randomUUID(), grant = randomUUID(), decision = randomUUID(), rateHash=hex();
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
  const syntheticEmail='synthetic.owner@example.invalid';
  const recipientDigest=createHash('sha256').update(syntheticEmail,'utf8').digest('hex');
  const organizerName=(await client.query('select name from public.workspace_users where id=$1',[original.organizer_id])).rows[0].name;
  await client.query('update public.contacts set email=$2 where id=(select target_contact_id from public.crm_secretariat_booking_pilot_grants where id=$1)',[original.grant_id,syntheticEmail]);
  await copy("crm_secretariat_booking_pilot_grants", original.grant_id, {id:grant,principal_id:principal,source_grant_id:source,decision_id:decision,delegation_public_key:key(),test_recipient_digest:recipientDigest,organizer_name:organizerName,revoked_at:null,not_before:start,expires_at:end});
  const syntheticTargetId=(await client.query('select target_contact_id from public.crm_secretariat_booking_pilot_grants where id=$1',[grant])).rows[0].target_contact_id;
  const serviceGrant=randomUUID(),serviceDecision=randomUUID();
  await copy('crm_secretariat_booking_pilot_grants',grant,{id:serviceGrant,decision_id:serviceDecision,delegation_public_key:key()});
  await client.query(`insert into public.crm_secretariat_booking_owner_decisions select
    (jsonb_populate_record(null::public.crm_secretariat_booking_owner_decisions,to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).*
    from public.crm_secretariat_booking_owner_decisions d where d.grant_id=$1`,[original.grant_id,serviceGrant,serviceDecision]);
  // Only test function identifiers are changed because the retained fixture
  // already has V1 functions. No existing function or production role changes.
  const makeTestFunction=(source,name,replacement)=>{
    const begin=source.indexOf(`create function public.${name}(`),end=source.indexOf('end $fn$;',begin);
    assert.ok(begin>=0&&end>begin);return source.slice(begin,end+'end $fn$;'.length).replaceAll(name,replacement);
  };
  const owner=(await client.query(`select u.id,i.id identity_id from workspace_users u join auth_identities i on i.id=u.auth_identity_id
    where u.workspace_id=$1 and u.role='owner' and u.status='active' and i.identity_purpose='human' and i.credential_state='active' limit 1`,[original.workspace_id])).rows[0];
  assert.ok(owner,'synthetic human Owner required');
  const sessionId=randomUUID();
  await client.query(`insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
    values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '10 minutes')`,[sessionId,hex(),owner.identity_id,owner.id,original.workspace_id]);
  await client.query(`update booking_publications set enabled=true,config=jsonb_set(config,'{title}',to_jsonb('SYNTHETIC test title'::text),true) where id=$1`,[original.publication_id]);
  await client.query('set session authorization neondb_owner');
  assert.equal((await client.query("select has_column_privilege('crm_website_sales_service_identity_owner','public.auth_identities','disabled_at','SELECT') allowed")).rows[0].allowed,false,'no disabled_at test lease');
  for(const role of ['crm_website_sales_metadata_owner','crm_website_sales_service_identity_owner']) {
    await client.query(`grant ${role} to neondb_owner with admin false,inherit false,set true granted by current_user`);
    await client.query(`grant create on schema public to ${role}`);
  }
  await client.query('set local role crm_website_sales_metadata_owner');
  if(!(await client.query("select to_regclass('public.crm_secretariat_booking_session_issuances') is not null present")).rows[0].present)
    await client.query(await stage('session_status'));
  await client.query(await stage('owner_test_consent'));
  await client.query(`insert into public.crm_secretariat_booking_test_targets(grant_id,target_contact_id,recipient_digest,operator_reference,not_before,expires_at)
    select id,target_contact_id,test_recipient_digest,$2::uuid,not_before,expires_at from public.crm_secretariat_booking_pilot_grants where id=$1`,[grant,randomUUID()]);
  await client.query('reset role');
  await client.query(await stage('session_hash_acl'));
  await client.query(await stage('claim_hash_acl'));
  await client.query(await stage('executor_read_policies'));
  await client.query(await stage('session_issuer_rights'));
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(`create function public.synthetic_service_contact_visible(p_id uuid) returns boolean language sql volatile security definer set search_path=pg_catalog,public
    as $fixture$ select exists(select 1 from public.contacts where id=p_id) $fixture$`);
  await client.query('revoke all on function public.synthetic_service_contact_visible(uuid) from public');
  await client.query('grant execute on function public.synthetic_service_contact_visible(uuid) to novalure_secretariat_booking_executor');
  await client.query('reset role');await client.query('reset session authorization');
  await client.query('savepoint service_baseline');
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[original.workspace_id,original.actor_user_id]);
  const serviceBefore=(await client.query('select public.synthetic_service_contact_visible($1) visible',[syntheticTargetId])).rows[0].visible;
  assert.equal(serviceBefore,true,'service actor can read its scoped contact before owner policies');
  await client.query('rollback to savepoint service_baseline');
  await client.query('set session authorization neondb_owner');
  await client.query('set local role crm_website_sales_service_identity_owner');
  await client.query(await stage('owner_identity_scope'));
  await client.query('reset role');
  await client.query(await stage('owner_disabled_gate'));
  await client.query('set local role crm_website_sales_service_identity_owner');
  await client.query(await stage('owner_publication_identity'));
  await client.query('reset role');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await stage('owner_organizer_scope'));
  await client.query('reset role');await client.query(await stage('owner_organizer_gate'));

  // Dedicated synthetic role; no role or privileges survive rollback.
  await client.query('reset session authorization');
  await client.query('create role crm_secretariat_test_target_owner nologin noinherit nobypassrls');
  await client.query('grant crm_secretariat_test_target_owner to neondb_owner with admin false,inherit false,set true');
  await client.query('set session authorization neondb_owner');
  await client.query('grant create on schema public to crm_secretariat_test_target_owner');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await readFile('migrations/staged/studio_secretariat_progress_source_scope.sql','utf8'));
  await client.query(await readFile('migrations/staged/studio_secretariat_test_target_scope.sql','utf8'));
  const scopeRights=await readFile('migrations/staged/studio_secretariat_test_target_scope_rights.sql','utf8');
  const scopeStop="raise exception 'SECRETARIAT_TEST_TARGET_SCOPE_RIGHTS_NOT_QUALIFIED' using errcode='42501';";
  await client.query('savepoint scope_guard');
  await assert.rejects(client.query(scopeRights),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_TEST_TARGET_SCOPE_RIGHTS_NOT_QUALIFIED'));
  await client.query('rollback to savepoint scope_guard');
  await client.query(scopeRights.replace(scopeStop,'null;')); // synthetic fixture only
  await client.query('reset role');
  const contactRights=await readFile('migrations/staged/studio_secretariat_test_contact_rights.sql','utf8');
  const contactStop="raise exception 'SECRETARIAT_TEST_CONTACT_RIGHTS_NOT_QUALIFIED' using errcode='42501';";
  await client.query('savepoint contact_guard');
  await assert.rejects(client.query(contactRights),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_TEST_CONTACT_RIGHTS_NOT_QUALIFIED'));
  await client.query('rollback to savepoint contact_guard');
  await client.query(contactRights.replace(contactStop,'null;')); // synthetic fixture only
  await client.query('set local role crm_secretariat_test_target_owner');
  const gate=await readFile('migrations/staged/studio_secretariat_test_contact_gate.sql','utf8');
  const gateStop="raise exception 'SECRETARIAT_TEST_CONTACT_NOT_QUALIFIED' using errcode='42501';";
  await client.query('savepoint gate_guard');
  await assert.rejects(client.query(gate),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_TEST_CONTACT_NOT_QUALIFIED'));
  await client.query('rollback to savepoint gate_guard');
  await client.query(gate.replace(gateStop,'null;')); // synthetic fixture only
  await client.query(`create function public.synthetic_test_contact_gate(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
    returns boolean language sql volatile security definer set search_path=pg_catalog,public
    as 'select public.crm_secretariat_test_contact_matches($1,$2,$3,$4,$5,$6,$7,$8)'`);
  await client.query('revoke all on function public.synthetic_test_contact_gate(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz) from public');
  await client.query('grant execute on function public.synthetic_test_contact_gate(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz) to novalure_tenant_app');
  await client.query(`create function public.synthetic_test_contact_rls(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid)
    returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
    begin if public.crm_secretariat_test_contact_matches($1,$2,$3,$4,$5,$6,$7,$8) is not true then return true;end if;
    return exists(select 1 from public.contacts where id=$9);end $body$`);
  await client.query(`create function public.synthetic_test_contact_write(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
    returns void language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
    begin if public.crm_secretariat_test_contact_matches($1,$2,$3,$4,$5,$6,$7,$8) is not true then raise exception 'PRECHECK_FAILED';end if;
    update public.contacts set id=id where id=$5;end $body$`);
  for(const name of ['synthetic_test_contact_rls(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid)','synthetic_test_contact_write(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)']) {
    await client.query(`revoke all on function public.${name} from public`);
    await client.query(`grant execute on function public.${name} to novalure_tenant_app`);
  }
  await client.query('reset role');await client.query('reset session authorization');
  const columns=(await client.query(`select a.attname,has_column_privilege('crm_secretariat_test_target_owner','public.contacts',a.attname,'SELECT') s,
    has_column_privilege('crm_secretariat_test_target_owner','public.contacts',a.attname,'UPDATE') u,
    has_column_privilege('crm_secretariat_test_target_owner','public.contacts',a.attname,'INSERT') i,
    has_column_privilege('crm_secretariat_test_target_owner','public.contacts',a.attname,'REFERENCES') r
    from pg_attribute a where a.attrelid='public.contacts'::regclass and a.attnum>0 and not a.attisdropped`)).rows;
  assert.deepEqual(columns.filter(x=>x.s).map(x=>x.attname).sort(),['email','id','workspace_id']);
  assert.deepEqual(columns.filter(x=>x.u).map(x=>x.attname),['id']);
  assert.equal(columns.some(x=>x.i),false,'no effective INSERT column access including PUBLIC');
  assert.equal(columns.some(x=>x.r),false,'no effective REFERENCES column access including PUBLIC');
  for(const privilege of ['INSERT','DELETE','TRUNCATE','TRIGGER','REFERENCES'])
    assert.equal((await client.query('select has_table_privilege($1,$2,$3) ok',['crm_secretariat_test_target_owner','public.contacts',privilege])).rows[0].ok,false,`no effective ${privilege}`);
  const g=(await client.query('select * from public.crm_secretariat_booking_pilot_grants where id=$1',[grant])).rows[0];
  const foreignContact={id:randomUUID()};
  await client.query(`insert into public.contacts(id,workspace_id,project_id,name,role,email)
    values($1,$2,$3,'Synthetic foreign contact','test','foreign.synthetic@example.invalid')`,
    [foreignContact.id,g.workspace_id,g.project_id]);
  const activation=(await client.query('select database_project,database_branch from public.crm_studio_source_activation')).rows[0];
  await client.query('set session authorization novalure_app');
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('neon.project_id',$3,true),set_config('neon.branch_id',$4,true)",[original.workspace_id,owner.id,activation.database_project,activation.database_branch]);
  const args=[grant,owner.id,owner.identity_id,sessionId,g.target_contact_id,g.test_recipient_digest,g.selected_start,g.selected_end];
  const check=async(values)=>{
    await client.query('savepoint gate_call');
    const result=(await client.query('select public.synthetic_test_contact_gate($1,$2,$3,$4,$5,$6,$7,$8) ok',values)).rows[0].ok;
    await client.query('rollback to savepoint gate_call');return result;
  };
  await client.query('savepoint direct_denied');
  await assert.rejects(client.query('select public.crm_secretariat_test_contact_matches($1,$2,$3,$4,$5,$6,$7,$8)',args),e=>e.code==='42501');
  await client.query('rollback to savepoint direct_denied');
  assert.equal(await check(args),true,'matching synthetic contact locked');
  await client.query('savepoint rls_foreign');
  assert.equal((await client.query('select public.synthetic_test_contact_rls($1,$2,$3,$4,$5,$6,$7,$8,$9) visible',[...args,foreignContact.id])).rows[0].visible,false,'direct RLS excludes existing foreign contact');
  await client.query('rollback to savepoint rls_foreign');
  await client.query('savepoint update_denied');
  await assert.rejects(client.query('select public.synthetic_test_contact_write($1,$2,$3,$4,$5,$6,$7,$8)',args),e=>e.code==='42501','RLS denies UPDATE');
  await client.query('rollback to savepoint update_denied');
  await client.query('savepoint changed_address');await client.query('reset session authorization');
  await client.query("update public.contacts set email='changed.synthetic@example.invalid' where id=$1",[g.target_contact_id]);
  await client.query('set session authorization novalure_app');
  assert.equal(await check(args),false,'changed actual contact address denied');
  await client.query('reset session authorization');await client.query('rollback to savepoint changed_address');
  await client.query('set session authorization novalure_app');

  assert.equal(await check([...args.slice(0,4),randomUUID(),...args.slice(5)]),false,'foreign contact denied');
  assert.equal(await check([...args.slice(0,5),hex(),...args.slice(6)]),false,'foreign digest denied');
  assert.equal(await check([args[0],randomUUID(),...args.slice(2)]),false,'foreign owner denied');
  await client.query("select set_config('app.tenant_id',$1,true)",[randomUUID()]);
  assert.equal(await check(args),false,'foreign workspace denied');
  await client.query('reset session authorization');await client.query('rollback');
  console.log('PASS: synthetic separate NOLOGIN contact role and scoped contact checks; provenance, concurrent row-lock behavior and calendar authority not proven');
} finally {
 try{await client?.query('rollback');}catch{} await client?.end().catch(()=>{});await concurrent?.end().catch(()=>{});
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
