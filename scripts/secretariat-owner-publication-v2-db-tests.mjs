import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {mock} from "node:test";
import {pathToFileURL} from "node:url";

// Reuses the named synthetic fixture only. No DATABASE_URL, new cluster,
// production data, provider calls, permanent rights or schema are involved.
// Synthetic decision rows, temporary table/RLS leases and SET SESSION
// AUTHORIZATION do not prove MFA/OIDC or production privilege qualification.
// Preserve the original node entry point while loading the same server-only TypeScript adapter as the CRM.
if (!process.execArgv.includes('--conditions=react-server') || !process.execArgv.includes('tsx')) {
  const child=spawnSync(process.execPath,['--experimental-test-module-mocks','--conditions=react-server','--import','tsx',process.argv[1]],{stdio:'inherit',windowsHide:true});
  if(child.error)throw child.error;
  process.exit(child.status??1);
}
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
  const syntheticEmail='hello@novalure.eu'; // Approved by the existing offline QA message binding.
  const recipientDigest=createHash('sha256').update(syntheticEmail,'utf8').digest('hex');
  const organizerName=(await client.query('select name from public.workspace_users where id=$1',[original.organizer_id])).rows[0].name;
  await client.query('update public.contacts set email=$2 where id=(select target_contact_id from public.crm_secretariat_booking_pilot_grants where id=$1)',[original.grant_id,syntheticEmail]);
  const selected=(await client.query('select selected_start,time_zone from crm_secretariat_booking_pilot_grants where id=$1',[original.grant_id])).rows[0];
  const {enumerateSlots,defaultBookingRules}=require('../src/lib/booking/rules.ts');
  const busy=(await client.query(`select blocked_starts_at as "startsAt",blocked_ends_at as "endsAt" from booking_reservations where workspace_id=$1 and organizer_id=$2 and state in ('held','processing','confirmed','uncertain','conflict')`,[original.workspace_id,original.organizer_id])).rows;
  const slots=[];
  for(let offset=1;offset<=7 && !slots.length;offset++){
    const date=new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
    slots.push(...enumerateSlots(date,defaultBookingRules,busy,Date.now()));
  }
  assert.ok(slots.length,'fixture requires a genuinely free working-hours slot');
  selected.selected_start=slots[0].startsAt;
  const summaryBytes=JSON.stringify({kind:'teams',location:'',startsAt:new Date(selected.selected_start).toISOString(),timeZone:selected.time_zone});
  const summaryHash=createHash('sha256').update(summaryBytes).digest('hex');
  await copy("crm_secretariat_booking_pilot_grants", original.grant_id, {id:grant,selected_start:slots[0].startsAt,selected_end:slots[0].endsAt,availability_date:slots[0].startsAt.slice(0,10),summary_digest:summaryHash,principal_id:principal,source_grant_id:source,decision_id:decision,delegation_public_key:key(),test_recipient_digest:recipientDigest,organizer_name:organizerName,revoked_at:null,not_before:start,expires_at:end});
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
  await client.query(`update booking_publications set enabled=true,config=jsonb_set(jsonb_set(config,'{title}',
    to_jsonb('SYNTHETIC test title'::text),true),'{channels}',coalesce(config->'channels','{}'::jsonb)||'{"chat":true}'::jsonb,true) where id=$1`,[original.publication_id]);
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
  await client.query(await stage('operator_target'));
  const operatorRef=randomUUID();
  const registration=(await client.query('select original_operation_id,original_revision,original_payload_hash,target_contact_id from crm_secretariat_booking_pilot_grants where id=$1',[grant])).rows[0];
  const targetArgs=[grant,registration.original_operation_id,registration.original_revision,registration.original_payload_hash,registration.target_contact_id,recipientDigest,operatorRef];
  const register=async(args)=>(await client.query('select public.crm_secretariat_register_test_target($1,$2,$3,$4,$5,$6,$7) ref',args)).rows[0].ref;
  for(const [index,value] of [[1,randomUUID()],[5,hex()]]){
    const changed=[...targetArgs];changed[index]=value;
    await client.query('savepoint wrong_target');
    await assert.rejects(register(changed),e=>e.code==='P0002');
    await client.query('rollback to savepoint wrong_target');
  }
  assert.equal(await register(targetArgs),operatorRef);
  assert.equal(await register(targetArgs),operatorRef);
  assert.equal((await client.query('select count(*)::int n from crm_secretariat_booking_test_targets where grant_id=$1',[grant])).rows[0].n,1);
  await client.query('savepoint revoke_target');
  await client.query('update crm_secretariat_booking_test_targets set revoked_at=clock_timestamp() where grant_id=$1 and operator_reference=$2',[grant,operatorRef]);
  await assert.rejects(register(targetArgs),e=>e.code==='P0002');
  await client.query('rollback to savepoint revoke_target');
  const runtimeAccess=await client.query(`select rolname from pg_roles where rolname in
    ('novalure_app','novalure_tenant_app','novalure_secretariat_booking_executor') and
    has_function_privilege(oid,'public.crm_secretariat_register_test_target(uuid,uuid,bigint,text,uuid,text,uuid)','EXECUTE')`);
  assert.equal(runtimeAccess.rowCount,0);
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
  const rights=await stage('owner_publication_rights');
  const contactRightsStage=await stage('owner_contact_rights');
  const policyTables=['booking_publications','contacts'];
  const policySnapshot=async()=>(await client.query(
    "select * from pg_catalog.pg_policies where schemaname='public' and tablename=any($1) order by tablename,policyname",[policyTables])).rows;
  const privilegeSnapshot=async()=>(await client.query(
    "select c.relname,c.relacl,a.attname,a.attacl from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid=c.oid where c.relnamespace='public'::regnamespace and c.relname=any($1) and a.attnum>0 and not a.attisdropped order by c.relname,a.attnum",[policyTables])).rows;
  const baselinePolicies=await policySnapshot(),baselinePrivileges=await privilegeSnapshot();
  for(const [table,column,install] of [['booking_publications','enabled',rights],['contacts','workspace_id',contactRightsStage]]){
    for(const change of [`revoke select(${column}) on public.${table} from crm_website_sales_metadata_owner`,
      `grant select(${column}) on public.${table} to crm_website_sales_metadata_owner with grant option`]){
      await client.query('savepoint changed_column_acl');
      await client.query(change);
      await assert.rejects(client.query(install),error=>error.code==='42501' && error.message.endsWith('_ACL_PROFILE_DENIED'));
      await client.query('rollback to savepoint changed_column_acl');
    }
  }
  await client.query(rights);
  const denyContactStage=async expected=>{
    await client.query('savepoint contact_guard');
    await assert.rejects(client.query(contactRightsStage),error=>error.code==='42501'&&error.message===expected);
    await client.query('rollback to savepoint contact_guard');
  };
  for(const sqlCase of [
    'alter policy secretariat_executor_read on public.contacts using (true)',
    'drop policy secretariat_executor_read on public.contacts; create policy secretariat_executor_read on public.contacts for select to crm_website_sales_metadata_owner',
    'drop policy secretariat_executor_lock on public.contacts; create policy secretariat_executor_lock on public.contacts for update to crm_website_sales_metadata_owner using (true)',
    'create policy synthetic_public_contact_read on public.contacts for select to public using (true)',
    'create policy synthetic_meta_contact_write on public.contacts for update to crm_website_sales_metadata_owner using (true) with check (true)',
    'grant select(name) on public.contacts to crm_website_sales_metadata_owner',
    'grant update(email) on public.contacts to crm_website_sales_metadata_owner',
    'grant insert(id) on public.contacts to crm_website_sales_metadata_owner',
  ]) {
    await client.query('savepoint contact_tamper');await client.query(sqlCase);
    await denyContactStage('SECRETARIAT_OWNER_CONTACT_EXISTING_PROFILE_DENIED');
    await client.query('rollback to savepoint contact_tamper');
  }
  // Exercise an inherited/SET ROLE path, not just direct table grants.
  await client.query('savepoint contact_member');await client.query('reset session authorization');
  await client.query('create role synthetic_contact_member nologin noinherit');
  await client.query('grant crm_website_sales_metadata_owner to synthetic_contact_member with inherit false,set true');
  await client.query('set session authorization neondb_owner');
  await denyContactStage('SECRETARIAT_OWNER_CONTACT_PROFILE_DENIED');
  await client.query('rollback to savepoint contact_member');
  await client.query(contactRightsStage);
  const addedPolicies=(await policySnapshot()).filter(p=>!baselinePolicies.some(b=>b.tablename===p.tablename && b.policyname===p.policyname));
  const ownedPolicies=policyTables.flatMap((table,i)=>['read','lock','read_fence','lock_fence'].map(suffix=>({
    table,name:'secretariat_owner_'+['publication','contact'][i]+'_'+suffix
  })));
  assert.deepEqual(addedPolicies.map(p=>p.tablename+'.'+p.policyname).sort(),ownedPolicies.map(p=>p.table+'.'+p.name).sort());
  assert.deepEqual(await privilegeSnapshot(),baselinePrivileges);
  for(const {table,name} of ownedPolicies)await client.query(`drop policy ${name} on public.${table}`);
  assert.deepEqual(await policySnapshot(),baselinePolicies);
  assert.deepEqual(await privilegeSnapshot(),baselinePrivileges);
  await client.query(rights);
  await client.query(contactRightsStage);
  await client.query('reset session authorization');await client.query('savepoint service_after_owner_policies');
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[original.workspace_id,original.actor_user_id]);
  const serviceAfter=(await client.query('select public.synthetic_service_contact_visible($1) visible',[syntheticTargetId])).rows[0].visible;
  assert.equal(serviceAfter,serviceBefore,'service actor contact read must remain unchanged without Owner context');
  await client.query('rollback to savepoint service_after_owner_policies');await client.query('set session authorization neondb_owner');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(`create function public.synthetic_owner_contact_visible(p_id uuid) returns boolean
    language sql volatile security definer set search_path=pg_catalog,public
    as $fixture$ select exists(select 1 from public.contacts where id=p_id) $fixture$`);
  await client.query('revoke all on function public.synthetic_owner_contact_visible(uuid) from public');
  await client.query('grant execute on function public.synthetic_owner_contact_visible(uuid) to novalure_app');
  for(const [name,table] of [['synthetic_owner_contact_lock','contacts'],['synthetic_owner_publication_lock','booking_publications']]) {
    await client.query(`create function public.${name}(p_id uuid) returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public
      as $fixture$ begin perform 1 from public.${table} where id=p_id for share;return found;end $fixture$`);
    await client.query(`revoke all on function public.${name}(uuid) from public`);
    await client.query(`grant execute on function public.${name}(uuid) to novalure_app`);
  }
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid)') is null missing")).rows[0].missing,true);
  await client.query(await stage('owner_candidate_metadata'));
  await client.query('reset role');await client.query('set local role crm_website_sales_service_identity_owner');
  await client.query(await stage('owner_candidate_identity'));
  await client.query('grant execute on function public.crm_secretariat_booking_owner_candidate(uuid,uuid) to novalure_app');
  await client.query('reset role');await client.query('set local role crm_website_sales_metadata_owner');
  const metadata=await stage('owner_decision_metadata');
  // Keep the historical object (including its ACL and dependencies) intact.
  // Install the candidate under its production name inside this rollback only.
  await client.query('alter function public.crm_secretariat_booking_executor_source(uuid,text,uuid) rename to fixture_predecessor_executor_source');
  await client.query(await stage('executor_source'));
  const sourceBody=(await stage('executor_source')).match(/as \$fn\$([\s\S]*?)\$fn\$/i)[1];
  assert.equal((await client.query("select prosrc from pg_proc where oid='public.crm_secretariat_booking_executor_source(uuid,text,uuid)'::regprocedure")).rows[0].prosrc,sourceBody);
  await client.query(`create function public.synthetic_decision_source(uuid,text,uuid) returns boolean language sql
    security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_booking_executor_source($1,$2,$3)'`);
  await client.query('revoke all on function public.synthetic_decision_source(uuid,text,uuid) from public');
  await client.query('grant execute on function public.synthetic_decision_source(uuid,text,uuid) to novalure_secretariat_booking_executor');
  await client.query(makeTestFunction(metadata,'crm_secretariat_booking_record_owner_decision','synthetic_v2_record_owner_decision'));
  await client.query('revoke all on function public.synthetic_v2_record_owner_decision(uuid,text,uuid,uuid,uuid,timestamptz) from public');
  await client.query('grant execute on function public.synthetic_v2_record_owner_decision(uuid,text,uuid,uuid,uuid,timestamptz) to crm_website_sales_service_identity_owner');
  await client.query('reset role');await client.query('set local role crm_website_sales_service_identity_owner');
  const identity=await stage('owner_decision_identity');
  let identityTest=makeTestFunction(
    identity,
    'crm_secretariat_booking_decide',
    'synthetic_v2_owner_decide'
  );
  identityTest=identityTest.replaceAll('crm_secretariat_booking_record_owner_decision','synthetic_v2_record_owner_decision');
  await client.query(identityTest);
  await client.query('revoke all on function public.synthetic_v2_owner_decide(uuid,uuid,text) from public');
  await client.query('grant execute on function public.synthetic_v2_owner_decide(uuid,uuid,text) to novalure_app');
  await client.query('reset role');
  const foreignGrant=randomUUID();
  await client.query('reset session authorization');
  await copy('crm_secretariat_booking_pilot_grants',grant,{id:foreignGrant,project_id:randomUUID(),decision_id:randomUUID(),delegation_public_key:key()});
  const g=(await client.query("select to_jsonb(g) value from crm_secretariat_booking_pilot_grants g where id=$1",[grant])).rows[0].value;
  const iso=value=>new Date(value).toISOString();
  await client.query('alter table crm_secretariat_booking_owner_decisions add column followup_receipt_id uuid, add column followup_command_digest text');
  const receiptId=randomUUID(),auditId=randomUUID(),requestHash=hex();
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[g.workspace_id,g.actor_user_id]);
  const sourceOriginal={operationId:g.original_operation_id,revision:g.original_revision,payloadHash:g.original_payload_hash,
    leadId:g.original_lead_id,submissionId:g.original_submission_id,acceptedAt:iso(g.original_accepted_at)};
  const followup={original:sourceOriginal,qualification:{outcome:'needs_information'},commandDigest:requestHash};
  const lead=(await client.query("update leads set metadata=metadata||jsonb_build_object('studioFollowup',$2::jsonb),version=version+1 where id=$1 returning version",
    [g.original_lead_id,JSON.stringify(followup)])).rows[0];
  await client.query("insert into audit_logs(id,workspace_id,project_id,actor_user_id,action,entity_type,entity_id) values($1,$2,$3,$4,'studio.followup.confirm','crm_command',$5)",
    [auditId,g.workspace_id,g.project_id,g.actor_user_id,g.original_lead_id]);
  await client.query(`insert into crm_command_receipts(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,request_hash,response,audit_reference,correlation_id,data_classification,data_purpose)
    values($1,$2,$3,$4,'studio.followup.confirm',$5,crm_studio_followup_uuid('crm-studio-followup-v1:effect',$6)::text,$7,$8,$9,$10,'NOVALURE_INTERNAL','crm_sales')`,
    [receiptId,g.workspace_id,g.project_id,g.actor_user_id,g.original_lead_id,g.original_operation_id,requestHash,
      JSON.stringify({status:'COMMITTED',persisted:true,receipt:{receiptId,original:sourceOriginal,commandDigest:requestHash,leadVersion:Number(lead.version)}}),auditId,randomUUID()]);
  const base={contractVersion:'crm-secretariat-booking-test-decision-v2',mode:'test',grantId:g.id,decisionId:g.decision_id,
    principalId:g.principal_id,delegationKeyDigest:createHash('sha256').update(Buffer.from(g.delegation_public_key,'base64url')).digest('hex'),
    ownerUserId:owner.id,ownerIdentityId:owner.identity_id,ownerSessionId:sessionId,ownerPreparedAt:new Date().toISOString(),
    workspaceId:g.workspace_id,projectId:g.project_id,actorUserId:g.actor_user_id,sourceGrantId:g.source_grant_id,
    originalOperationId:g.original_operation_id,originalRevision:g.original_revision,originalPayloadHash:g.original_payload_hash,
    originalLeadId:g.original_lead_id,originalSubmissionId:g.original_submission_id,originalContactId:g.original_contact_id,
    originalAcceptedAt:iso(g.original_accepted_at),targetContactId:g.target_contact_id,testRecipientDigest:g.test_recipient_digest,testConsent:true,organizerId:g.organizer_id,organizerName:g.organizer_name,
    publicationId:g.publication_id,publicationRevision:g.publication_revision,appointmentTypeId:g.appointment_type_id,
    connectionId:g.connection_id,connectionRevision:g.connection_revision,calendarId:g.calendar_id,appointmentKind:g.appointment_kind,
    eventTitle:g.event_title,selectedStart:iso(g.selected_start),selectedEnd:iso(g.selected_end),availabilityDate:g.availability_date,
    timeZone:g.time_zone,consentReference:g.consent_reference,summaryDigest:g.summary_digest,holdKey:g.hold_key,
    receiverDeploymentId:g.receiver_deployment_id,receiverRevision:g.receiver_revision,notBefore:iso(g.not_before),expiresAt:iso(g.expires_at)};
  const bytes=value=>JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))));
  const activation=(await client.query('select database_project,database_branch from public.crm_studio_source_activation')).rows[0];
  assert.ok(activation,'synthetic Source activation required');
  await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true)",[activation.database_project,activation.database_branch]);
  await client.query('select set_config($1,$2,true),set_config($3,$4,true)', ['app.tenant_id',original.workspace_id,'app.actor_id',owner.id]);
  await client.query('set session authorization novalure_app');
  await client.query('savepoint direct_gate');
  await assert.rejects(client.query('select public.crm_secretariat_booking_owner_disabled_gate($1,$2,$3,$4)',[original.workspace_id,owner.id,owner.identity_id,sessionId]),e=>e.code==='42501');
  await client.query('rollback to savepoint direct_gate');
  const decide=async (id=grant,sid=sessionId,value=base)=>(await client.query('select public.synthetic_v2_owner_decide($1,$2,$3) digest',[id,sid,bytes(value)])).rows[0].digest;
  const candidateRead=async (id=grant,sid=sessionId)=>(await client.query('select public.crm_secretariat_booking_owner_candidate($1,$2) result',[id,sid])).rows[0].result;
  const denied=async fn=>{await client.query('savepoint denied_owner');await assert.rejects(fn,e=>e.code==='42501');await client.query('rollback to savepoint denied_owner');};
  await client.query('savepoint direct_contact_rls');
  await client.query("select set_config('app.secretariat_owner_grant',$1,true),set_config('app.secretariat_owner_identity',$2,true),set_config('app.secretariat_owner_session',$3,true)",[grant,owner.identity_id,sessionId]);
  const contactVisible=async()=>(await client.query('select public.synthetic_owner_contact_visible($1) visible',[g.target_contact_id])).rows[0].visible;
  const ownerLock=async(name,id)=>(await client.query(`select public.${name}($1) visible`,[id])).rows[0].visible;
  assert.equal(await contactVisible(),true,'matching Owner must see its synthetic target');
  assert.equal(await ownerLock('synthetic_owner_contact_lock',g.target_contact_id),true,'matching Owner contact lock');
  assert.equal(await ownerLock('synthetic_owner_publication_lock',g.publication_id),true,'matching Owner publication lock');
  await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);assert.equal(await contactVisible(),false,'wrong actor');
  await client.query("select set_config('app.actor_id',$1,true),set_config('app.secretariat_owner_grant',$2,true)",[owner.id,foreignGrant]);
  assert.equal(await contactVisible(),false,'foreign project');
  assert.equal(await ownerLock('synthetic_owner_contact_lock',g.target_contact_id),false,'foreign project contact lock');
  assert.equal(await ownerLock('synthetic_owner_publication_lock',g.publication_id),false,'foreign project publication lock');
  await client.query("select set_config('app.secretariat_owner_grant',$1,true)",[grant]);
  await client.query('reset session authorization');
  await client.query('update public.crm_secretariat_booking_test_targets set revoked_at=clock_timestamp() where grant_id=$1',[grant]);
  await client.query('set session authorization novalure_app');assert.equal(await contactVisible(),false,'revoked test target');
  await client.query('rollback to savepoint direct_contact_rls');
  await client.query('savepoint candidate_preview');
  const preview=await candidateRead();
  assert.ok(preview&&Object.keys(preview).sort().join(',')==='candidate,recipientEmail,validUntil');
  assert.equal(createHash('sha256').update(preview.recipientEmail,'utf8').digest('hex'),recipientDigest);
  assert.equal(preview.candidate.grantId,grant);assert.ok(Date.parse(preview.validUntil)>Date.now());
  assert.equal(await candidateRead(foreignGrant),null,'foreign project cannot read a candidate');
  await client.query('rollback to savepoint candidate_preview');
  await denied(()=>decide(foreignGrant));
  await denied(()=>decide(grant,sessionId,{...base,testConsent:false}));
  await denied(()=>decide(grant,sessionId,{...base,testRecipientDigest:'0'.repeat(64)}));
  await denied(()=>decide(grant,sessionId,{...base,organizerName:'Synthetic different organizer'}));
  await client.query('savepoint changed_recipient');await client.query('reset session authorization');
  await client.query("update public.contacts set email='different.synthetic@example.invalid' where id=$1",[g.target_contact_id]);
  await client.query('set session authorization novalure_app');assert.equal(await candidateRead(),null);await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint changed_recipient');
  await client.query('savepoint revoked_target');await client.query('reset session authorization');
  await client.query('update public.crm_secretariat_booking_test_targets set revoked_at=clock_timestamp() where grant_id=$1',[grant]);
  await client.query('set session authorization novalure_app');assert.equal(await candidateRead(),null);await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint revoked_target');
  for(const title of ['SYNTHETIC changed',42,true]) {
    await client.query('savepoint title_case');await client.query('reset session authorization');
    await client.query("update booking_publications set config=jsonb_set(config,'{title}',$2::jsonb,true) where id=$1",[original.publication_id,JSON.stringify(title)]);
    await client.query('set session authorization novalure_app');
    await assert.rejects(decide(),e=>e.code==='42501');await client.query('rollback to savepoint title_case');
  }
  await client.query('savepoint bad_actor');await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);
  await assert.rejects(decide(),e=>e.code==='42501');await client.query('rollback to savepoint bad_actor');
  await client.query('savepoint bad_mfa');await client.query('reset session authorization');
  await client.query("update auth_sessions set mfa_verified_at=clock_timestamp()-interval '16 minutes' where id=$1",[sessionId]);
  await client.query('set session authorization novalure_app');await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint bad_mfa');
  await client.query('savepoint revoked_session');await client.query('reset session authorization');
  await client.query("update auth_sessions set revoked_at=clock_timestamp(),revoked_reason='synthetic test' where id=$1",[sessionId]);
  await client.query('set session authorization novalure_app');await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint revoked_session');
  await client.query('savepoint disabled_identity');await client.query('reset session authorization');
  await client.query('update public.auth_identities set disabled_at=clock_timestamp() where id=$1',[owner.identity_id]);
  await client.query('set session authorization novalure_app');await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint disabled_identity');
  await client.query('savepoint enabled_rls');await client.query('reset session authorization');
  await client.query('alter table public.auth_identities enable row level security');
  await client.query('set session authorization novalure_app');await assert.rejects(decide(),e=>e.code==='42501');
  await client.query('rollback to savepoint enabled_rls');
  await client.query('savepoint replica_case');await client.query('reset session authorization');
  await client.query("set local session_replication_role='replica'");await client.query('set session authorization novalure_app');
  await assert.rejects(decide(),e=>e.code==='42501');await client.query('rollback to savepoint replica_case');
  // Hold a real conflicting row lock across expiry: NO KEY UPDATE remains
  // compatible with the fixture session's FK KEY SHARE on the identity.
  await client.query('savepoint expiry_case');await client.query('reset session authorization');
  const shortSession=randomUUID();
  await client.query(`insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
    values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '3 seconds')`,[shortSession,hex(),owner.identity_id,owner.id,original.workspace_id]);
  const pid=(await client.query('select pg_backend_pid() pid')).rows[0].pid;
  await concurrent.query('begin');
  await concurrent.query('select id from public.auth_identities where id=$1 for no key update',[owner.identity_id]);
  await client.query('set session authorization novalure_app');
  const expiryResult=decide(grant,shortSession,{...base,ownerSessionId:shortSession}).then(()=>null,e=>e);
  let waited=false;
  for(let n=0;n<40&&!waited;n++) {
    waited=(await concurrent.query("select wait_event_type='Lock' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
    if(!waited)await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(waited,true,'Owner decision must actually wait on the identity lock');
  await new Promise(resolve=>setTimeout(resolve,3200));
  await concurrent.query('rollback');
  const expiryError=await expiryResult;assert.equal(expiryError?.code,'42501','expired session must be denied after lock wait');
  await client.query('rollback to savepoint expiry_case');
  await client.query('savepoint candidate_expiry');await client.query('reset session authorization');
  const shortCandidateSession=randomUUID();
  await client.query(`insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
    values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '3 seconds')`,[shortCandidateSession,hex(),owner.identity_id,owner.id,original.workspace_id]);
  await concurrent.query('begin');
  await concurrent.query('select id from public.auth_identities where id=$1 for no key update',[owner.identity_id]);
  await client.query('set session authorization novalure_app');
  const pendingCandidate=candidateRead(grant,shortCandidateSession);
  let candidateWaited=false;
  for(let n=0;n<40&&!candidateWaited;n++) {
    candidateWaited=(await concurrent.query("select wait_event_type='Lock' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
    if(!candidateWaited)await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(candidateWaited,true,'candidate read must actually wait on the identity lock');
  await new Promise(resolve=>setTimeout(resolve,3200));await concurrent.query('rollback');
  assert.equal(await pendingCandidate,null,'expired session must not receive the candidate or recipient');
  await client.query('rollback to savepoint candidate_expiry');
  // Test instrumentation, not a production trigger: block INSIDE the
  // receipt INSERT using a second session's transactional advisory lock.
  // This demonstrates revalidation after an actual INSERT wait; it does not
  // claim that a real unique-index conflict was exercised.
  await client.query('savepoint receipt_insert_expiry');await client.query('reset session authorization');
  await client.query('set session authorization neondb_owner');await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(`create function public.synthetic_wait_owner_receipt() returns trigger language plpgsql set search_path=pg_catalog as $fixture$
    begin perform pg_advisory_xact_lock(hashtextextended('synthetic:owner-receipt-insert-wait',0));return new;end $fixture$`);
  await client.query(`create trigger zz_synthetic_wait_owner_receipt before insert on public.crm_secretariat_booking_owner_test_consents
    for each row execute function public.synthetic_wait_owner_receipt()`);
  await client.query('reset role');await client.query('reset session authorization');
  const receiptSession=randomUUID();
  await client.query(`insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
    values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '3 seconds')`,[receiptSession,hex(),owner.identity_id,owner.id,original.workspace_id]);
  await concurrent.query('begin');
  await concurrent.query("select pg_advisory_xact_lock(hashtextextended('synthetic:owner-receipt-insert-wait',0))");
  await client.query("set local lock_timeout='8s'");await client.query('set session authorization novalure_app');
  const pendingReceipt=decide(grant,receiptSession,{...base,ownerSessionId:receiptSession}).then(()=>null,e=>e);
  let receiptWaited=false;
  for(let n=0;n<40&&!receiptWaited;n++) {
    receiptWaited=(await concurrent.query("select wait_event_type='Lock' and wait_event='advisory' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
    if(!receiptWaited)await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(receiptWaited,true,'receipt INSERT must actually wait on the test advisory lock');
  await new Promise(resolve=>setTimeout(resolve,3200));await concurrent.query('rollback');
  const receiptError=await pendingReceipt;assert.equal(receiptError?.code,'42501','expired authority during receipt INSERT must be denied');
  await client.query('rollback to savepoint receipt_insert_expiry');
  await client.query('reset session authorization');
  const effects=(await client.query(`select
    (select count(*)::int from public.crm_secretariat_booking_owner_decisions where grant_id=$1) decisions,
    (select count(*)::int from public.crm_secretariat_booking_owner_test_consents where grant_id=$1) receipts`,[grant])).rows[0];
  assert.deepEqual(effects,{decisions:0,receipts:0},'expired receipt INSERT must leave no decision or receipt');
  await client.query('set session authorization novalure_app');
  // Repeat with a fresh synthetic Principal whose authority (rather than the
  // personal session) expires while the receipt INSERT is blocked.
  await client.query('savepoint principal_insert_expiry');await client.query('reset session authorization');
  const shortPrincipal=randomUUID(),shortDelegation=randomUUID(),shortSource=randomUUID(),shortGrant=randomUUID(),shortDecision=randomUUID(),shortKey=key();
  await client.query('update public.crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1',[principal]);
  const principalDeadline=new Date(Date.now()+6500).toISOString();
  await copy('crm_studio_service_principals',principal,{id:shortPrincipal,revoked_at:null,expires_at:principalDeadline});
  await copy('crm_studio_service_delegations',delegation,{id:shortDelegation,workload_id:shortPrincipal,expires_at:principalDeadline});
  await copy('crm_studio_source_grants',source,{id:shortSource,workload_id:shortPrincipal,studio_delegation_id:shortDelegation,credential_hash:hex(),expires_at:principalDeadline,owner_test_expires_at:principalDeadline});
  await copy('crm_secretariat_booking_pilot_grants',grant,{id:shortGrant,principal_id:shortPrincipal,source_grant_id:shortSource,decision_id:shortDecision,delegation_public_key:shortKey});
  await client.query('set session authorization neondb_owner');await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(`insert into public.crm_secretariat_booking_test_targets(grant_id,target_contact_id,recipient_digest,operator_reference,not_before,expires_at)
    select id,target_contact_id,test_recipient_digest,$2::uuid,not_before,expires_at from public.crm_secretariat_booking_pilot_grants where id=$1`,[shortGrant,randomUUID()]);
  await client.query(`create function public.synthetic_wait_principal_receipt() returns trigger language plpgsql set search_path=pg_catalog as $fixture$
    begin perform pg_advisory_xact_lock(hashtextextended('synthetic:principal-receipt-insert-wait',0));return new;end $fixture$`);
  await client.query(`create trigger zz_synthetic_wait_principal_receipt before insert on public.crm_secretariat_booking_owner_test_consents
    for each row execute function public.synthetic_wait_principal_receipt()`);
  await client.query('reset role');await client.query('reset session authorization');
  await concurrent.query('begin');
  await concurrent.query("select pg_advisory_xact_lock(hashtextextended('synthetic:principal-receipt-insert-wait',0))");
  await client.query("set local lock_timeout='10s'");await client.query('set session authorization novalure_app');
  const shortDecisionBody={...base,grantId:shortGrant,decisionId:shortDecision,principalId:shortPrincipal,sourceGrantId:shortSource,
    delegationKeyDigest:createHash('sha256').update(Buffer.from(shortKey,'base64url')).digest('hex')};
  await client.query('savepoint principal_decision');
  const pendingPrincipal=decide(shortGrant,sessionId,shortDecisionBody).then(()=>null,e=>e);
  let principalWaited=false;
  for(let n=0;n<40&&!principalWaited;n++) {
    principalWaited=(await concurrent.query("select wait_event_type='Lock' and wait_event='advisory' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
    if(!principalWaited)await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(principalWaited,true,'principal case must actually wait inside receipt INSERT');
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(principalDeadline)-Date.now()+250)));
  await concurrent.query('rollback');
  const principalError=await pendingPrincipal;assert.equal(principalError?.code,'42501','expired Principal during receipt INSERT must be denied');
  await client.query('rollback to savepoint principal_decision');
  await client.query('reset session authorization');
  const principalEffects=(await client.query(`select
    (select count(*)::int from public.crm_secretariat_booking_owner_decisions where grant_id=$1) decisions,
    (select count(*)::int from public.crm_secretariat_booking_owner_test_consents where grant_id=$1) receipts,
    (select count(*)::int from public.crm_secretariat_booking_pilot_grants where id=$1) grants`,[shortGrant])).rows[0];
  assert.deepEqual(principalEffects,{decisions:0,receipts:0,grants:1},'expired Principal must leave no decision or receipt');
  await client.query('rollback to savepoint principal_insert_expiry');
  await client.query('set session authorization novalure_app');
  const result=await decide();assert.equal(result.decisionHash,createHash('sha256').update(bytes(base)).digest('hex'));
  assert.ok(Date.parse(result.validUntil)>Date.now(),'stored decision must be currently valid');
  assert.deepEqual(await decide(),result,'same owner decision must replay without extending its deadline');
  await client.query('reset session authorization');
  const receipt=(await client.query(`select d.valid_until,c.decision_hash,c.recipient_digest from public.crm_secretariat_booking_owner_decisions d
    join public.crm_secretariat_booking_owner_test_consents c on c.grant_id=d.grant_id where d.grant_id=$1`,[grant])).rows[0];
  assert.equal(iso(receipt.valid_until),result.validUntil);assert.equal(receipt.decision_hash,result.decisionHash);
  assert.equal(receipt.recipient_digest,recipientDigest);
  await client.query('savepoint decision_to_source');
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await client.query("select set_config('app.actor_id',$1,true),set_config('app.tenant_id',$2,true)",[g.actor_user_id,g.workspace_id]);
  const checkSource=async(hash)=>(await client.query('select public.synthetic_decision_source($1,$2,$3) ok',[grant,hash,principal])).rows[0].ok;
  assert.equal(await checkSource(hex()),false,'unrelated decision must remain denied');
  assert.equal(await checkSource(result.decisionHash),true,'current source must recognize the actually stored decision');
  await client.query('rollback to savepoint decision_to_source');
  await client.query('savepoint current_hold_installer');
  await client.query('set session authorization neondb_owner');
  await assert.rejects(client.query(await stage('hold_rights')),
    error=>error.code==='42501'&&error.message==='SECRETARIAT_HOLD_RIGHTS_NOT_QUALIFIED');
  await client.query('rollback to savepoint current_hold_installer');
  await client.query('savepoint dedicated_counter');
  const channel=randomUUID(),counterNonce=randomUUID();
  const holdBody=JSON.stringify({idempotencyKey:g.hold_key,recipientEmail:syntheticEmail,recipientName:'',startsAt:iso(g.selected_start)});
  const holdHash=createHash('sha256').update('{"action":"hold","body":'+holdBody+'}').digest('hex');
  await client.query(`insert into booking_channel_sessions(id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,
    token_hash,ip_hash,origin,channel,language,binding_id,relation,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,$8,'trusted:chat','chat','en',$9,jsonb_build_object('source','secretariat_pilot','sourceId',$9::text),$10)`,
    [channel,g.workspace_id,g.organizer_id,g.publication_id,g.appointment_type_id,g.publication_revision,hex(),hex(),grant,end]);
  await client.query('insert into crm_secretariat_booking_pilot_sessions(grant_id,session_id) values($1,$2)',[grant,channel]);
  await client.query('insert into crm_secretariat_booking_transport_nonces(grant_id,nonce,decision_hash,request_hash,expires_at) values($1,$2,$3,$4,$5)',
    [grant,counterNonce,result.decisionHash,holdHash,end]);
  await client.query('set session authorization neondb_owner');
  await client.query(await stage('hold_writer_role'));
  // Apply the booking-session projection from the current base finalize stage
  // inside this rollback: the retained predecessor predates publication_revision.
  const finalize=await stage('finalize');
  const sessionProjection=finalize.split('\n').find(line=>line.startsWith('grant select(')&&line.includes(' on public.booking_channel_sessions to crm_website_sales_metadata_owner;'));
  assert.ok(sessionProjection);
  await client.query(sessionProjection);
  await client.query('grant crm_secretariat_hold_writer to neondb_owner with admin false,inherit false,set true granted by current_user');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await stage('hold_counter_scope'));
  await client.query(await stage('hold_message_binding'));
  await client.query(await sql('scope'));
  await client.query('reset role');
  await client.query(await sql('gate'));
  await client.query(await stage('hold_counter_rights'));
  await client.query('grant create on schema public to crm_secretariat_hold_writer');
  await client.query('set local role crm_secretariat_hold_writer');
  await client.query(await stage('hold_counter_write'));
  await client.query('reset role');
  await client.query('revoke create on schema public from crm_secretariat_hold_writer');
  await client.query('revoke crm_secretariat_hold_writer from neondb_owner granted by current_user');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await stage('executor_organizer'));
  await client.query(await stage('executor_payload'));
  if(!(await client.query("select to_regclass('public.crm_secretariat_booking_claim_bindings') is not null present")).rows[0].present)
    await client.query(await stage('claim_binding'));
  await client.query(await stage('executor_claim_hold'));
  await client.query(`create function public.synthetic_hold_checks(uuid,uuid,text,uuid,uuid,timestamptz,text) returns boolean[]
    language sql volatile security definer set search_path=pg_catalog,public as
    'select array[public.crm_secretariat_booking_executor_source($2,$3,$1),public.crm_secretariat_booking_executor_organizer($1,$2,$3),
    public.crm_secretariat_booking_executor_check_payload($1,$2,$3,$4,''hold'',null,$5,$6,$7,null,null)]'`);
  await client.query('revoke all on function public.synthetic_hold_checks(uuid,uuid,text,uuid,uuid,timestamptz,text) from public');
  await client.query('grant execute on function public.synthetic_hold_checks(uuid,uuid,text,uuid,uuid,timestamptz,text) to novalure_secretariat_booking_executor');
  await client.query('grant execute on function public.crm_secretariat_booking_executor_claim_hold(uuid,uuid,text,uuid,uuid,text,text) to novalure_secretariat_booking_executor');
  await client.query(`create function public.synthetic_counter(uuid,boolean) returns void language sql security definer
    set search_path=pg_catalog,public as 'select public.crm_secretariat_increment_hold_counter($1,$2)'`);
  await client.query('revoke all on function public.synthetic_counter(uuid,boolean) from public');
  await client.query('grant execute on function public.synthetic_counter(uuid,boolean) to novalure_secretariat_booking_executor');
  await client.query(`create function public.synthetic_hold_operation(uuid,uuid,text,uuid,uuid) returns void language sql security definer
    set search_path=pg_catalog,public as 'select public.crm_secretariat_insert_hold_operation($1,$2,$3,$4,$5)'`);
  await client.query('revoke all on function public.synthetic_hold_operation(uuid,uuid,text,uuid,uuid) from public');
  await client.query('grant execute on function public.synthetic_hold_operation(uuid,uuid,text,uuid,uuid) to novalure_secretariat_booking_executor');
  await client.query('reset role');await client.query('reset session authorization');
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await client.query(`select set_config('app.secretariat_hold_session',$1,true),set_config('app.secretariat_hold_grant',$2,true),
    set_config('app.secretariat_hold_nonce',$3,true),set_config('app.actor_id',$4,true),set_config('app.tenant_id',$5,true)`,
    [channel,grant,counterNonce,g.actor_user_id,g.workspace_id]);
  const opArgs=[channel,g.hold_key,holdBody,randomUUID(),randomUUID()];
  await client.query('savepoint foreign_project_operation');
  await client.query("select set_config('app.secretariat_hold_grant',$1,true)",[foreignGrant]);
  await assert.rejects(client.query('select public.synthetic_hold_operation($1,$2,$3,$4,$5)',opArgs),e=>['42501','P0002'].includes(e.code));
  await client.query('rollback to savepoint foreign_project_operation');
  await denied(()=>client.query('select public.synthetic_hold_operation($1,$2,$3,$4,$5)',[channel,g.hold_key,'{}',opArgs[3],opArgs[4]]));
  assert.deepEqual((await client.query('select public.synthetic_hold_checks($1,$2,$3,$4,$5,$6,$7) checks',
    [principal,grant,result.decisionHash,channel,g.hold_key,g.selected_start,recipientDigest])).rows[0].checks,[true,true,true],'source, organizer, hold payload');
  const held=(await client.query('select public.crm_secretariat_booking_executor_claim_hold($1,$2,$3,$4,$5,$6,$7) result',
    [principal,grant,result.decisionHash,channel,counterNonce,'{"action":"hold","body":'+holdBody+'}',holdBody])).rows[0].result;
  assert.equal(held.claimed,true);
  await denied(()=>client.query('select public.synthetic_counter($1,true)',[randomUUID()]));
  await client.query('reset session authorization');
  assert.deepEqual((await client.query('select request_count,hold_count from booking_channel_sessions where id=$1',[channel])).rows[0],
    {request_count:1,hold_count:1});
  assert.equal((await client.query("select has_column_privilege('crm_website_sales_metadata_owner','booking_channel_sessions','hold_count','UPDATE') allowed")).rows[0].allowed,false);
  await client.query('set session authorization neondb_owner');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query('grant references(id) on public.crm_secretariat_booking_pilot_grants to neondb_owner');
  await client.query('grant execute on function public.crm_secretariat_mark_hold_on_insert() to neondb_owner');
  await client.query('reset role');
  await client.query(await stage('message_policy'));
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query('revoke execute on function public.crm_secretariat_mark_hold_on_insert() from neondb_owner');
  await client.query('revoke references(id) on public.crm_secretariat_booking_pilot_grants from neondb_owner');
  await client.query('reset role');
  await client.query('reset session authorization');
  await client.query('set session authorization novalure_app');
  await client.query("select set_config('app.actor_id',$1,true),set_config('app.tenant_id',$2,true)",[g.organizer_id,g.workspace_id]);
  const bookingId=randomUUID();
  const reservation=await client.query(`insert into booking_reservations
    (id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,starts_at,ends_at,
     blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key,recipient_email)
    values($1,$2,$3,'microsoft','teams',$4,$5,$6,$7,$8,$9,$8,$9,'held',$10,$11,$12,$13,$14)
    returning secretariat_message_policy policy,secretariat_message_grant_id grant_id`,[bookingId,g.workspace_id,g.organizer_id,
    g.connection_id,g.connection_revision,g.calendar_id,g.event_title,g.selected_start,g.selected_end,end,
    JSON.stringify(require('../src/lib/booking/rules.ts').defaultBookingRules),hex(),held.coreKey,syntheticEmail]);
  assert.deepEqual(reservation.rows,[{policy:'outlook_only',grant_id:grant}]);
  // Use the ordinary booking login and its actual ACL before any provider dispatch.
  assert.equal((await client.query("update booking_channel_operations set state='succeeded',booking_id=$2 where id=$1 and state='attempting'",[held.operationId,bookingId])).rowCount,1);
  await client.query('reset session authorization');
  await client.query('set session authorization neondb_owner');
  await client.query('grant crm_secretariat_hold_writer to neondb_owner with admin false,inherit false,set true granted by current_user');
  await client.query('grant create on schema public to crm_secretariat_hold_writer');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await stage('confirm_scope'));
  await client.query('reset role');
  await client.query(await stage('confirm_rights'));
  await client.query('set local role crm_secretariat_hold_writer');
  await client.query(await stage('confirm_write'));
  await client.query('reset role');
  await client.query('revoke create on schema public from crm_secretariat_hold_writer');
  await client.query('revoke crm_secretariat_hold_writer from neondb_owner granted by current_user');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await stage('executor_claim_confirm'));
  await client.query(await stage('confirmed_binding'));
  const effectSignature='public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text)';
  if (!(await client.query('select to_regprocedure($1) is null missing',[effectSignature])).rows[0].missing)
    await client.query('alter function '+effectSignature+' rename to synthetic_previous_effect_check');
  await client.query(await stage('dispatch_receipt'));
  await client.query(await stage('effect_preflight'));
  await client.query('grant execute on function public.crm_secretariat_bind_dispatch(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text) to novalure_secretariat_booking_executor');

  await client.query('grant execute on function public.crm_secretariat_booking_executor_claim_confirm(uuid,uuid,text,uuid,uuid,uuid,text,text,text) to novalure_secretariat_booking_executor');
  await client.query('reset role');await client.query('reset session authorization');
  const confirmBody='{"bookingId":"'+bookingId+'","consent":true,"summary":'+summaryBytes+'}';
  const confirmRequest='{"action":"confirm","body":'+confirmBody+'}';
  async function confirmationNonce() {
    const nonce=randomUUID();
    await client.query("insert into public.crm_secretariat_booking_transport_nonces(grant_id,nonce,decision_hash,request_hash,expires_at,transaction_id) values($1,$2,$3,$4,$5,pg_current_xact_id())",
      [grant,nonce,result.decisionHash,createHash('sha256').update(confirmRequest).digest('hex'),end]);
    await client.query('set session authorization novalure_secretariat_booking_executor');
    await client.query("select set_config('app.actor_id',$1,true),set_config('app.secretariat_hold_nonce','',true),set_config('app.secretariat_hold_body_hash','',true)",[g.actor_user_id]);
    return [principal,grant,result.decisionHash,channel,nonce,bookingId,confirmRequest,confirmBody,summaryBytes];
  }
  const confirmSQL='select public.crm_secretariat_booking_executor_claim_confirm($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
  const firstArgs=await confirmationNonce();
  await denied(()=>client.query(confirmSQL,firstArgs.map((v,i)=>i===1?foreignGrant:v)));
  await denied(()=>client.query(confirmSQL,firstArgs.map((v,i)=>i===5?randomUUID():v)));
  const confirmed=(await client.query(confirmSQL,firstArgs)).rows[0].result;
  assert.equal(confirmed.claimed,true);assert.equal(confirmed.bookingId,bookingId);
  await client.query('reset session authorization');
  const replay=(await client.query(confirmSQL,await confirmationNonce())).rows[0].result;
  assert.equal(replay.claimed,false);assert.equal(replay.operationId,confirmed.operationId);
  await client.query('reset session authorization');
  await client.query('set session authorization novalure_app');
  await client.query("select set_config('app.actor_id',$1,true)",[g.organizer_id]);
  const checkBinding=async(session,booking,digest)=>(await client.query('select public.crm_secretariat_confirmed_booking($1,$2,$3) matched',
    [session,booking,digest])).rows[0].matched;
  assert.equal(await checkBinding(channel,bookingId,recipientDigest),true,'signed confirmation and actual held booking');
  assert.equal(await checkBinding(randomUUID(),bookingId,recipientDigest),false);
  assert.equal(await checkBinding(channel,randomUUID(),recipientDigest),false);
  assert.equal(await checkBinding(channel,bookingId,hex()),false);
  // The actual reservation must pass the calendar bridge before the booking enters processing.
  await client.query('reset session authorization');
  await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
  await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
  await client.query('set session authorization neondb_owner');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query('grant execute on function public.crm_secretariat_confirmed_calendar(uuid,uuid,text,uuid,uuid,uuid,bigint) to crm_booking_reconnect_writer_owner');
  await client.query(await stage('dispatch_calendar_rights'));
  await client.query('reset role');
  await client.query(await stage('reconnect_connection_rights'));
  await client.query(await stage('refresh_connection_read'));
  await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');
  await client.query('set local role crm_booking_reconnect_writer_owner');
  for(const name of ['refresh_attempts','refresh_start_grants','refresh_start_lock','refresh_start','refresh_open_gate','confirm_refresh_open','refresh_rotation']){
    await client.query(await stage(name));
  }
  const refreshGrant=randomUUID(),refreshAttempt=randomUUID(),refreshKey=key();
  await client.query('grant execute on function public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint),public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text) to novalure_secretariat_booking_executor');
  await client.query('reset role');
  await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
  await client.query('reset session authorization');
  await client.query('revoke crm_booking_reconnect_writer_owner from neondb_owner');
  await client.query('set session authorization novalure_app');
  const calendarArgs=[channel,bookingId,recipientDigest,g.workspace_id,g.organizer_id,g.connection_id,g.connection_revision];
  const open=async args=>(await client.query('select public.crm_secretariat_confirm_refresh_open($1,$2,$3,$4,$5,$6,$7) allowed',args)).rows[0].allowed;
  assert.equal(await open(calendarArgs),true,'booking role must see its confirmed calendar');
  assert.equal(await open(calendarArgs.map((v,i)=>i===1?randomUUID():v)),false);
  // The fixture uses one rolled-back database transaction. Transport adapters switch to
  // the real PostgreSQL logins. The independent durable-commit test covers crash recovery.
  const scope={workspaceId:g.workspace_id,actorId:g.organizer_id},ownerSession={workspaceId:g.workspace_id,userId:g.organizer_id};
  const accountId=randomUUID(),calendar={id:g.calendar_id,name:'Synthetic',canWrite:true,canRead:true,protectedReadOnly:false,teamsSupported:true,meetSupported:false};
  const markerBinding=hex(), markerExpiry=Date.now()+240000;
  const markerUrl=new URL('https://fixture.blob.core.windows.net/secretariat-pilot/'+grant);
  markerUrl.search=new URLSearchParams({spr:'https',sr:'b',sp:'c',se:new Date(markerExpiry).toISOString(),
    skoid:'fixture',sktid:'fixture',skt:'fixture',ske:'fixture',skv:'fixture',sv:'fixture',sks:'b',sig:'fixture'});
  const env={NODE_ENV:'test',BOOKING_ENGINE_ENABLED:'1',BOOKING_MESSAGES_ENABLED:'1',SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED:'1',
    SECRETARIAT_INVITATION_PROVIDER:'azure',SECRETARIAT_INVITATION_CLAIM:JSON.stringify({account:'fixture',url:markerUrl.href,
      binding:markerBinding,tokenDigest:createHash('sha256').update('renewed').digest('hex')}),
    SECRETARIAT_BOOKING_CONNECTION_ID:g.connection_id,OAUTH_TOKEN_ENCRYPTION_KEY:'synthetic'.repeat(5),MICROSOFT_CLIENT_ID:'fixture',MICROSOFT_CLIENT_SECRET:'fixture',
    BOOKING_TEST_BINDINGS_JSON:JSON.stringify([{workspaceId:g.workspace_id,userId:g.organizer_id,provider:'microsoft',accountId,calendarId:g.calendar_id}]),
    BOOKING_MAIL_TEST_BINDINGS_JSON:JSON.stringify([{workspaceId:g.workspace_id,userId:g.organizer_id,recipientEmail:syntheticEmail}])};
  assert.ok(!process.env.VERCEL_ENV&&process.env.BOOKING_PRODUCTION_ENABLED!=='1');
  const prior=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]])),network=globalThis.fetch;
  try {
    Object.assign(process.env,env);
    const tx={query:async(sql,args)=>(await client.query(sql,args)).rows,queryOne:async(sql,args)=>(await client.query(sql,args)).rows[0],
      execute:async(sql,args)=>(await client.query(sql,args)).rowCount};
    const substitute=(id,overrides)=>{const file=require.resolve('../src/lib/'+id+'.ts');const exports={...require(file),...overrides};mock.module(pathToFileURL(file).href,{namedExports:exports,defaultExport:exports});};
    const bookingLogin=async()=>{await client.query('reset session authorization');await client.query('set session authorization novalure_app');
      await client.query("select set_config('app.actor_id',$1,true),set_config('app.tenant_id',$2,true)",[g.organizer_id,g.workspace_id]);};
    substitute('db/tenant-client',{withTenantTransaction:async(s,run)=>{assert.deepEqual(s,scope);await bookingLogin();return run(tx);}});
    substitute('booking/repository',{withBookingTransaction:async(s,run)=>{assert.deepEqual(s,ownerSession);await bookingLogin();return run(tx,s);}});
    let revokeAfterDispatch=false;
    const refreshBody={connectionId:g.connection_id,connectionRevision:Number(g.connection_revision),refreshAttemptId:refreshAttempt,startGrantId:refreshGrant};
    const refreshRequest={action:'refresh_start',body:refreshBody};
    substitute('booking/secretariat-executor-transaction',{
      startSecretariatRefresh:async()=>{await client.query('reset session authorization');await client.query('set session authorization novalure_secretariat_booking_executor');
        await client.query("select set_config('app.actor_id',$1,true)",[g.actor_user_id]);
        const args=[principal,refreshGrant,g.connection_id,refreshAttempt,g.connection_revision,randomUUID(),Math.floor(Date.now()/1000)+90,refreshKey,JSON.stringify(refreshRequest)];
        return (await tx.queryOne('select public.crm_booking_refresh_start($1,$2,$3,$4,$5,$6,$7,$8,$9) result',args)).result;},
      bindInvitationDispatch:async(input,s,b,o,facts)=>{assert.equal(s,channel);assert.equal(b,bookingId);await client.query('reset session authorization');
        const fresh=await confirmationNonce(),hash=require('../src/lib/crm-command.ts').crmPayloadDigest(facts);
        assert.equal((await tx.queryOne('select public.crm_secretariat_bind_dispatch($1,$2,$3,$4,$5,$6,$7,$8,$9) ok',
          [principal,grant,result.decisionHash,s,b,o,fresh[4],hash,createHash('sha256').update(confirmRequest).digest('hex')])).ok,true);
        if(revokeAfterDispatch){
          await client.query('reset session authorization');
          await client.query('update public.crm_studio_source_grants set revoked_at=clock_timestamp() where id=$1',[source]);
        }
        await bookingLogin();
        const dispatchOpen=async op=>(await tx.queryOne('select public.crm_secretariat_dispatch_refresh_open($1,$2,$3,$4,$5) ok',
          [s,b,op,recipientDigest,hash])).ok;
        assert.equal(await dispatchOpen(randomUUID()),false);
        assert.equal(await dispatchOpen(o),!revokeAfterDispatch);
        return {grantId:grant,binding:markerBinding,expiresAt:markerExpiry};}
    });
    const connections=require('../src/lib/booking/connections.ts');
    const encrypted=connections.encryptBookingTokens(scope,'microsoft',{accessToken:'expired',refreshToken:'fixture'});
    await client.query('reset session authorization');
    await client.query("update booking_calendar_connections set account_id=$2,calendars=$3,encrypted_tokens=$4,expires_at='2000-01-01' where id=$1",
      [g.connection_id,accountId,JSON.stringify([calendar]),encrypted]);
    await client.query(`insert into public.crm_secretariat_booking_refresh_start_grants(id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,connection_revision,ciphertext_hash,start_public_key,not_before,expires_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp(),clock_timestamp()+interval '3 minutes')`,
      [refreshGrant,g.workspace_id,principal,g.actor_user_id,g.organizer_id,g.connection_id,g.connection_revision,createHash('sha256').update(encrypted).digest('hex'),refreshKey]);
    await client.query(`insert into booking_setup_sets(workspace_id,user_id,kind,communication) values($1,$2,'teams','{"enabled":true}')
      on conflict(workspace_id,user_id,kind) do update set communication=booking_setup_sets.communication||excluded.communication`,[g.workspace_id,g.organizer_id]);
    let rotations=0,writes=0,markers=0;
    globalThis.fetch=async(url,init)=>{const target=new URL(String(url));
      if(target.hostname==='fixture.blob.core.windows.net'){
        assert.equal(target.href,markerUrl.href);assert.equal(init.method,'PUT');markers++;
        return new Response(null,{status:markers===1?201:412,headers:{etag:'"fixture"','x-ms-request-id':'fixture'}});
      }
      if(target.host==='login.microsoftonline.com'){rotations++;return Response.json({access_token:'renewed',expires_in:3600});}
      assert.equal(target.host,'graph.microsoft.com');assert.equal(new Headers(init?.headers).get('authorization'),'Bearer renewed');
      if(target.pathname.endsWith('/calendarView'))return Response.json({value:[]});
      if(target.pathname.endsWith('/me'))return Response.json({id:accountId,mail:syntheticEmail});
      if(target.pathname==='/v1.0/me/calendars/'+encodeURIComponent(g.calendar_id)&&!init?.method)
        return Response.json({id:g.calendar_id,name:'Synthetic calendar',canEdit:true,allowedOnlineMeetingProviders:['teamsForBusiness']});
      assert.equal(init?.method,'POST');const body=JSON.parse(init.body);assert.deepEqual(body.attendees.map(a=>a.emailAddress.address),[syntheticEmail]);
      writes++;return Response.json({...body,id:'fixture-event','@odata.etag':'W/"1"'});};
    const options={now:()=>Date.parse(start)+10000,secretariatPilotSessionId:channel,
      secretariatRefreshAuthorization:{start:refreshRequest},secretariatDispatchAuthorization:{}};
    const {confirmBooking}=require('../src/lib/booking/service.ts');
    await assert.rejects(confirmBooking(ownerSession,bookingId,{now:options.now}),{code:'SECRETARIAT_CONFIRMATION_REQUIRED'});
    assert.deepEqual([rotations,writes],[0,0]);
    await client.query('savepoint before_revocation_case');
    revokeAfterDispatch=true;
    const denied=await confirmBooking(ownerSession,bookingId,options);
    assert.notEqual(denied.state,'confirmed');
    assert.equal(writes,0,'revoked source must prevent Outlook dispatch');
    assert.equal(rotations,1);
    await client.query('rollback to savepoint before_revocation_case');
    revokeAfterDispatch=false;
    rotations=0;
    for(let i=0;i<2;i++){const record=await confirmBooking(ownerSession,bookingId,options);assert.equal(record.state,'confirmed',(await tx.queryOne('select error_code from booking_operations where id=$1',[record.operationId]))?.error_code);assert.equal(record.providerEventId,'fixture-event');}
    assert.deepEqual([rotations,writes,markers],[1,1,1]);
    assert.equal((await tx.queryOne('select count(*)::int n from booking_message_jobs where booking_id=$1',[bookingId])).n,0);
    console.log('PASS: confirmBooking, real SQL roles, one simulated refresh and invitation, replay zero, CRM jobs zero.');
  }finally{globalThis.fetch=network;for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
  await client.query('reset session authorization');
  await client.query('set session authorization neondb_owner');
  const dependency=(await client.query("select to_regprocedure('public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint)') is not null installed")).rows[0];
  console.log('Private refresh gate installed in isolated predecessor:',dependency.installed);
  await client.query('reset session authorization');
  await client.query('rollback to savepoint dedicated_counter');
  const counts=(await client.query(`select
    (select count(*)::int from public.crm_secretariat_booking_owner_decisions where grant_id=$1) decisions,
    (select count(*)::int from public.crm_secretariat_booking_owner_test_consents where grant_id=$1) receipts`,[grant])).rows[0];
  assert.deepEqual(counts,{decisions:1,receipts:1});
  const contactPolicies=(await client.query(`select polname,polcmd,polpermissive,
    encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') qual_hash,
    pg_get_expr(polwithcheck,polrelid) check_expr from pg_policy
    where polrelid='public.contacts'::regclass and polname in ('secretariat_executor_read','secretariat_executor_lock') order by polname`)).rows;
  const contactRights=(await client.query(`select a.attname,
    has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'SELECT') can_select,
    has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'UPDATE') can_update
    from pg_attribute a where a.attrelid='public.contacts'::regclass and a.attnum>0 and not a.attisdropped
    and (has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'SELECT')
      or has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'UPDATE')) order by a.attname`)).rows;
  console.log('Synthetic contacts catalog:',JSON.stringify({policies:contactPolicies,rights:contactRights}));
  assert.deepEqual((await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p
    where p.oid=any($1::oid[]) order by p.oid`,[existingFunctions.map(x=>x.oid)])).rows,existingFunctions,'existing function owners/ACL unchanged');
  await client.query('rollback');
  assert.equal((await client.query("select to_regprocedure('public.synthetic_v2_owner_decide(uuid,uuid,text)') is null absent")).rows[0].absent,true);
  console.log('PASS: synthetic V2 personal Owner/MFA and publication/title/revision checks; renamed test functions and test-only install lease');
} finally {
  if(concurrent){try{await concurrent.query('rollback');}catch{}await concurrent.end().catch(()=>{});}
  if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
  if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
