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
  await copy("crm_secretariat_booking_pilot_grants", original.grant_id, {id:grant,principal_id:principal,source_grant_id:source,decision_id:decision,delegation_public_key:key(),revoked_at:null,not_before:start,expires_at:end});
  await client.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [original.grant_id,grant,decision]);
  const foreignGrant = randomUUID(), foreignDecision = randomUUID();
  await copy("crm_secretariat_booking_pilot_grants", grant, {id:foreignGrant,project_id:randomUUID(),decision_id:foreignDecision,delegation_public_key:key()});
  await client.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [grant,foreignGrant,foreignDecision]);
  await client.query(`update public.booking_publications set enabled=true,config=jsonb_set(jsonb_set(config,'{channels}',coalesce(config->'channels','{}'::jsonb)||'{"chat":true}'::jsonb,true),'{title}',to_jsonb('SYNTHETIC test title'::text),true) where id=$1`,[original.publication_id]);
  await client.query(`insert into booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts) values($1,$2,'session',clock_timestamp(),12)`,[original.publication_id,rateHash]);
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await sql("scope"));
  await client.query("reset role");
  await client.query(await sql("gate"));
  const sessionId=randomUUID(), operationId=randomUUID(), tokenHash=hex();
  // The retained fixture predates this exact column ACL already present in
  // current staged finalize.sql; reproduce it transactionally, without a
  // broader SELECT or a synthetic read/lock policy.
  const revisionSelect=(await client.query("select has_column_privilege('crm_website_sales_metadata_owner','public.booking_channel_sessions','publication_revision','SELECT') present")).rows[0].present;
  if (!revisionSelect) await client.query("grant select(publication_revision) on public.booking_channel_sessions to crm_website_sales_metadata_owner");
  // Use only staged scoped read/lock policies and the staged hash ACL. No
  // synthetic read/lock policies or additional table grants are permitted.
  await client.query(await stage("session_hash_acl"));
  await client.query(await stage("claim_hash_acl"));
  await client.query(await stage("executor_read_policies"));
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await stage("executor_organizer"));
  await client.query(await stage("session_status"));
  await client.query("reset role");
  await client.query(await stage("session_issuer_rights"));
  const policyHashes=(await client.query(`select c.relname,p.polname,
    case when p.polqual is null then null else encode(digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') end as using_hash,
    case when p.polwithcheck is null then null else encode(digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polwithcheck,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') end as check_hash
    from pg_policy p join pg_class c on c.oid=p.polrelid where
    (c.relname in('booking_channel_sessions','booking_channel_operations','booking_reservations') and p.polname in('secretariat_executor_read','secretariat_executor_lock')) or
    (c.relname='booking_channel_rate_buckets' and p.polname in('secretariat_issuer_budget_read','secretariat_issuer_budget_insert','secretariat_issuer_budget_update')) order by c.relname,p.polname`)).rows;
  assert.equal(policyHashes.length,9,"expected staged policies");
  const budgetTriggerHash=(await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash from pg_proc p
    where p.oid='public.crm_secretariat_booking_budget_guard()'::regprocedure`)).rows[0].hash;
  console.log('synthetic staged policy hashes:',JSON.stringify(policyHashes));
  console.log(`synthetic budget trigger body sha256=${budgetTriggerHash}`);
  if (process.env.SECRETARIAT_POLICY_CATALOG_ONLY === '1') {
    const updateTriggers=(await client.query(`select c.relname,t.tgname,t.tgtype,t.tgenabled,t.tgisinternal
      from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relname in ('booking_channel_sessions','booking_channel_rate_buckets')
      and not t.tgisinternal and (t.tgtype & 16)=16 order by c.relname,t.tgname`)).rows;
    console.log('synthetic non-internal UPDATE triggers:',JSON.stringify(updateTriggers));
    const profile=(await client.query(`select tg.tgtype,tg.tgenabled,tg.tgqual is null no_when,tg.tgnargs,
      f.prosecdef,f.proconfig,f.provolatile,f.proparallel
      from pg_trigger tg join pg_proc f on f.oid=tg.tgfoid where tg.tgrelid='public.booking_channel_rate_buckets'::regclass
      and tg.tgname='secretariat_issuer_budget_guard'`)).rows[0];
    console.log('synthetic budget trigger profile:',JSON.stringify(profile));
    const policyHash=table=>policyHashes.find(x=>x.relname===table&&x.polname==='secretariat_executor_read').using_hash;
    const guardSql=(await stage('hold_rights')).replaceAll('PENDING_OPERATIONS_HASH',policyHash('booking_channel_operations'))
      .replaceAll('PENDING_RESERVATIONS_HASH',policyHash('booking_reservations'));
    const runGuard=async expected=>{
      await client.query('savepoint hold_guard');
      await assert.rejects(client.query(guardSql),e=>e.code==='42501' && e.message===expected);
      await client.query('rollback to savepoint hold_guard');
    };
    await runGuard('SECRETARIAT_HOLD_RIGHTS_NOT_QUALIFIED');
    for (const timing of ['before update on public.booking_channel_rate_buckets for each row when (false)',
      'after update on public.booking_channel_rate_buckets for each row']) {
      await client.query('savepoint tampered_trigger');
      await client.query('drop trigger secretariat_issuer_budget_guard on public.booking_channel_rate_buckets');
      await client.query(`create trigger secretariat_issuer_budget_guard ${timing} execute function public.crm_secretariat_booking_budget_guard()`);
      await runGuard('SECRETARIAT_HOLD_BUDGET_PROFILE_DENIED');
      await client.query('rollback to savepoint tampered_trigger');
    }
    await client.query(`create function public.synthetic_later_before_update() returns trigger language plpgsql as $fixture$ begin return new; end $fixture$`);
    for (const table of ['booking_channel_sessions','booking_channel_rate_buckets']) {
      await client.query('savepoint later_trigger');
      await client.query(`create trigger zz_synthetic_later before update on public.${table} for each row execute function public.synthetic_later_before_update()`);
      await runGuard('SECRETARIAT_HOLD_OTHER_TRIGGER_DENIED');
      await client.query(`alter table public.${table} enable replica trigger zz_synthetic_later`);
      await runGuard('SECRETARIAT_HOLD_OTHER_TRIGGER_DENIED');
      await client.query('rollback to savepoint later_trigger');
      for (const shape of ['after update on TABLE for each row','before update on TABLE for each statement',
        'after update on TABLE for each statement','constraint after update on TABLE deferrable initially deferred for each row']) {
        await client.query('savepoint other_trigger');
        const definition=shape.replace('TABLE',`public.${table}`);
        const statement=definition.startsWith('constraint ')
          ? `create constraint trigger zz_synthetic_other ${definition.slice('constraint '.length)} execute function public.synthetic_later_before_update()`
          : `create trigger zz_synthetic_other ${definition} execute function public.synthetic_later_before_update()`;
        await client.query(statement);
        await runGuard('SECRETARIAT_HOLD_OTHER_TRIGGER_DENIED');
        await client.query('rollback to savepoint other_trigger');
      }
    }
    console.log('PASS: closed Hold guard rejects altered WHEN/timing and additional UPDATE row/statement/constraint triggers');
    await client.query('rollback');
  } else {
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await stage("session_issue"));
  await client.query(await stage("executor_payload"));
  const existingBinding=(await client.query("select to_regclass('public.crm_secretariat_booking_claim_bindings') is not null present")).rows[0].present;
  if (!existingBinding) await client.query(await stage("claim_binding"));
  const bindingColumns=(await client.query(`select array_agg(attname::text order by attnum) cols from pg_attribute
    where attrelid='public.crm_secretariat_booking_claim_bindings'::regclass and attnum>0 and not attisdropped`)).rows[0].cols;
  assert.deepEqual(bindingColumns,['grant_id','nonce','session_id','operation_id','action','client_key','request_hash','body_hash','recorded_at'],"retained synthetic binding must have current columns");
  const bindingProfile=(await client.query(`select c.relrowsecurity and c.relforcerowsecurity and c.relowner='crm_website_sales_metadata_owner'::regrole
    and exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and pg_get_constraintdef(k.oid)='PRIMARY KEY (grant_id, nonce)') safe
    from pg_class c where c.oid='public.crm_secretariat_booking_claim_bindings'::regclass`)).rows[0];
  assert.equal(bindingProfile.safe,true,"retained synthetic binding must have expected owner, FORCE RLS and nonce primary key");
  await client.query("reset role");
  const originalHoldRights=await stage("hold_rights");
  const closedStatement="raise exception 'SECRETARIAT_HOLD_RIGHTS_NOT_QUALIFIED' using errcode='42501';";
  assert.equal(originalHoldRights.split(closedStatement).length,2,"only qualification stop may be removed in isolated SQL copy");
  await client.query(originalHoldRights.replace(closedStatement,"null;"));
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(`create function public.synthetic_test_hold(uuid,uuid,text,uuid,uuid,text,text,bigint) returns jsonb
    language plpgsql volatile security definer set search_path=pg_catalog,public as $test$
    begin
      if public.crm_secretariat_booking_executor_consume($2,$3,encode(public.digest(convert_to($6,'UTF8'),'sha256'),'hex'),$5,$8,$1) is not true
      then return jsonb_build_object('error','NONCE_DENIED');end if;
      return public.crm_secretariat_booking_executor_claim_hold($1,$2,$3,$4,$5,$6,$7);
    end $test$`);
  await client.query("revoke all on function public.synthetic_test_hold(uuid,uuid,text,uuid,uuid,text,text,bigint) from public");
  await client.query("grant execute on function public.synthetic_test_hold(uuid,uuid,text,uuid,uuid,text,text,bigint) to novalure_secretariat_booking_executor");
  await client.query(await stage("hold_message_binding"));
  await client.query(await stage("executor_claim_hold"));
  await client.query("reset role");
  const bodyHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const scopeHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const gate = "public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)";
  const scope = "public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)";
  const organizer = "public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)";
  const issuer = "public.crm_secretariat_booking_executor_issue_session(uuid,uuid,text,uuid,text,uuid,uuid,text,text)";
  for (const fn of [gate, scope, organizer, issuer]) for (const role of ["novalure_app","novalure_tenant_app","novalure_secretariat_booking_executor"])
    assert.equal((await client.query("select has_function_privilege($1,$2::regprocedure,'execute') allowed", [role,fn])).rows[0].allowed, false, `${role}: direct EXECUTE denied`);
  for (const fn of [gate, scope, organizer, issuer])
    assert.equal((await client.query("select exists(select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') allowed", [fn])).rows[0].allowed,false,"PUBLIC EXECUTE denied");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(`create function public.synthetic_test_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date) returns boolean
    language sql volatile security definer set search_path=pg_catalog,public as $test$
    select public.crm_secretariat_booking_executor_check_payload($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    $test$`);
  await client.query("revoke all on function public.synthetic_test_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date) from public");
  await client.query("grant execute on function public.synthetic_test_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date) to novalure_secretariat_booking_executor");
  await client.query(`create function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) returns text
    language plpgsql volatile security definer set search_path=pg_catalog,public as $test$
    begin
      if public.crm_secretariat_booking_executor_consume($2,$3,encode(public.digest(convert_to($5,'UTF8'),'sha256'),'hex'),$4,$9,$1) is not true then return 'NONCE_DENIED';end if;
      return public.crm_secretariat_booking_executor_issue_session($1,$2,$3,$4,$5,$6,$7,$8,'${rateHash}');
    end $test$`);
  await client.query("revoke all on function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) from public");
  await client.query("grant execute on function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) to novalure_secretariat_booking_executor");
  await client.query("reset role");
  await client.query("revoke create on schema public from crm_website_sales_metadata_owner");
  await client.query("revoke crm_website_sales_metadata_owner from neondb_owner granted by current_user");
  await client.query("reset session authorization");
  const activation = (await client.query("select database_project,database_branch from public.crm_studio_source_activation")).rows[0];
  assert.ok(activation);
  const payloadFixture=(await client.query(`select g.hold_key,g.availability_date::text availability_date,g.selected_start,
    c.email from crm_secretariat_booking_pilot_grants g join contacts c on c.id=g.target_contact_id and c.workspace_id=g.workspace_id where g.id=$1`,[grant])).rows[0];
  assert.ok(payloadFixture?.email?.endsWith('@example.invalid'),"Synthetic contact fixture required");
  const recipientHash=createHash('sha256').update(payloadFixture.email.toLowerCase(),'utf8').digest('hex');
  await client.query("set session authorization novalure_secretariat_booking_executor");
  await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)", [activation.database_project,activation.database_branch,original.workspace_id,original.actor_user_id]);
  for (const fn of ["crm_secretariat_booking_organizer_gate","crm_secretariat_booking_organizer_scope"]) {
    await client.query("savepoint direct_call");
    await assert.rejects(client.query(`select public.${fn}($1,$2,$3,$4)`,[principal,grant,original.decision_hash,original.organizer_id]),e=>e.code==="42501","direct executor call denied");
    await client.query("rollback to savepoint direct_call");
  }
  const request = JSON.stringify({action:'session',body:{operationId,sessionId,tokenHash}});
  const expires = Math.floor(Date.now()/1000)+120;
  const issue = async (g=grant,nonce=randomUUID()) => (await client.query("select public.synthetic_test_issue($1,$2,$3,$4,$5,$6,$7,$8,$9) result",[principal,g,original.decision_hash,nonce,request,operationId,sessionId,tokenHash,expires])).rows[0].result;
  await client.query('savepoint issuer_replica');
  await client.query('reset session authorization');
  await client.query("update booking_channel_rate_buckets set attempts=11 where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash]);
  await client.query("set local session_replication_role='replica'");
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await assert.rejects(issue(),e=>e.code==='42501',"otherwise valid Issuer input denies replica mode");
  await client.query('rollback to savepoint issuer_replica');
  await client.query('reset session authorization');
  assert.equal((await client.query("select count(*)::int n from booking_channel_sessions where id=$1",[sessionId])).rows[0].n,0,"replica did not create session");
  assert.equal((await client.query("select attempts from booking_channel_rate_buckets where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash])).rows[0].attempts,12,"replica did not alter existing budget");
  await client.query('set session authorization novalure_secretariat_booking_executor');
  assert.equal(await issue(foreignGrant),'NONCE_DENIED',"foreign project denied by real Source");
  for(const title of ['SYNTHETIC changed title',42,true]) {
    await client.query('savepoint issuer_title');await client.query('reset session authorization');
    await client.query("update booking_publications set config=jsonb_set(config,'{title}',$2::jsonb,true) where id=$1",[original.publication_id,JSON.stringify(title)]);
    await client.query('set session authorization novalure_secretariat_booking_executor');
    await assert.rejects(issue(),e=>e.code==='42501'&&e.message==='SECRETARIAT_SESSION_PUBLICATION_DENIED',"Issuer denies changed/non-string title without revision change");
    await client.query('rollback to savepoint issuer_title');
  }
  await client.query('savepoint budget_limit');
  await assert.rejects(issue(),e=>e.code==='42501',"existing 12-use bucket denies a thirteenth session");
  await client.query('rollback to savepoint budget_limit');
  await client.query('reset session authorization');
  assert.equal((await client.query("select attempts from booking_channel_rate_buckets where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash])).rows[0].attempts,12,"denied attempt rolled back");
  await client.query("update booking_channel_rate_buckets set attempts=11 where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash]);
  await client.query('set session authorization novalure_secretariat_booking_executor');
  const nonce=randomUUID();
  assert.equal(await issue(grant,nonce),'CREATED',"synthetic valid Source, organizer and session issue");
  const payload=async (g,session,action,hold,start,recipient,date) => (await client.query(
    'select public.synthetic_test_payload($1,$2,$3,$4,$5,null,$6,$7,$8,null,$9) accepted',
    [principal,g,original.decision_hash,session,action,hold,start,recipient,date])).rows[0].accepted;
  assert.equal(await payload(grant,sessionId,'availability',null,null,null,payloadFixture.availability_date),true,"availability payload consistency");
  assert.equal(await payload(grant,sessionId,'hold',payloadFixture.hold_key,payloadFixture.selected_start,recipientHash,null),true,"hold payload consistency");
  assert.equal(await payload(foreignGrant,sessionId,'hold',payloadFixture.hold_key,payloadFixture.selected_start,recipientHash,null),false,"foreign project payload denied");
  assert.equal(await payload(grant,randomUUID(),'hold',payloadFixture.hold_key,payloadFixture.selected_start,recipientHash,null),false,"different session denied");
  assert.equal(await payload(grant,sessionId,'hold',payloadFixture.hold_key,payloadFixture.selected_start,hex(),null),false,"different recipient denied");
  assert.equal(await payload(grant,sessionId,'hold',payloadFixture.hold_key,new Date(payloadFixture.selected_start.getTime()+60000),recipientHash,null),false,"different slot denied");
  const holdBody=JSON.stringify({idempotencyKey:payloadFixture.hold_key,recipientEmail:payloadFixture.email.toLowerCase(),recipientName:'',startsAt:payloadFixture.selected_start.toISOString()});
  const holdRequest=`{"action":"hold","body":${holdBody}}`;
  const hold=async (g=grant,holdNonce=randomUUID(),requestBytes=holdRequest,bodyBytes=holdBody) => (await client.query(
    'select public.synthetic_test_hold($1,$2,$3,$4,$5,$6,$7,$8) result',
    [principal,g,original.decision_hash,sessionId,holdNonce,requestBytes,bodyBytes,expires])).rows[0].result;
  assert.deepEqual(await hold(foreignGrant),{error:'NONCE_DENIED'},"foreign project hold denied");
  for(const title of ['SYNTHETIC changed title',42,true]) {
    await client.query('savepoint hold_title');await client.query('reset session authorization');
    await client.query("update booking_publications set config=jsonb_set(config,'{title}',$2::jsonb,true) where id=$1",[original.publication_id,JSON.stringify(title)]);
    await client.query('set session authorization novalure_secretariat_booking_executor');
    await assert.rejects(hold(),e=>e.code==='42501',"Hold denies changed/non-string title without revision change");
    await client.query('rollback to savepoint hold_title');
  }
  await client.query('savepoint hold_bytes');
  await assert.rejects(hold(grant,randomUUID(),holdRequest,` ${holdBody}`),e=>e.code==='42501',"different body bytes denied");
  await client.query('rollback to savepoint hold_bytes');
  // Test-only rows are inserted by QA under a savepoint. No existing row or
  // trigger is disabled, and these two rows are rolled back before the claim.
  await client.query('savepoint active_holds');
  await client.query('reset session authorization');
  const testReservation=randomUUID();
  await client.query(`insert into booking_reservations(id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,
    starts_at,ends_at,blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key)
    select $2,workspace_id,organizer_id,'microsoft','teams',connection_id,connection_revision,calendar_id,'SYNTHETIC hold',selected_start,selected_end,
      selected_start,selected_end,'held',clock_timestamp()+interval '1 minute','{}'::jsonb,$3,$4 from crm_secretariat_booking_pilot_grants where id=$1`,
    [grant,testReservation,hex(),randomUUID()]);
  for (const [state,booking] of [['attempting',null],['succeeded',testReservation]])
    await client.query(`insert into booking_channel_operations(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state)
      values($1,$2,$3,$4,'hold',$5,$6,$7,$8,$9)`,[randomUUID(),original.workspace_id,original.organizer_id,sessionId,randomUUID(),randomUUID(),hex(),booking,state]);
  await client.query('set local role crm_website_sales_metadata_owner');
  const visible=(await client.query(`select count(*)::int n from booking_channel_operations o left join booking_reservations b on b.id=o.booking_id
    where o.session_id=$1 and o.action='hold' and (o.state in('attempting','unknown') or b.state in('processing','uncertain') or (b.state='held' and b.expires_at>clock_timestamp()))`,[sessionId])).rows[0].n;
  assert.equal(visible,2,"service RLS exposes both active operation and referenced reservation");
  await client.query('reset role');await client.query('set session authorization novalure_secretariat_booking_executor');
  await assert.rejects(hold(),e=>e.code==='42501'&&e.message==='SECRETARIAT_HOLD_LIMIT',"two active Holds block another");
  await client.query('rollback to savepoint active_holds');
  await client.query('savepoint six_holds');
  await client.query('reset session authorization');
  await client.query('update booking_channel_sessions set hold_count=6 where id=$1',[sessionId]);
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await assert.rejects(hold(),e=>e.code==='42501'&&e.message==='SECRETARIAT_HOLD_LIMIT',"six session Holds block another");
  await client.query('rollback to savepoint six_holds');
  await client.query('savepoint hold_budget');
  await client.query('reset session authorization');
  await client.query(`insert into booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts) values($1,$2,'hold',clock_timestamp(),20)`,[original.publication_id,rateHash]);
  await client.query('set session authorization novalure_secretariat_booking_executor');
  await assert.rejects(hold(),e=>e.code==='42501'&&e.message==='SECRETARIAT_HOLD_LIMIT',"twenty budget uses block another");
  await client.query('rollback to savepoint hold_budget');
  await client.query('savepoint revoked_hold');
  await client.query('reset session authorization');
  await client.query('update crm_secretariat_booking_pilot_grants set revoked_at=clock_timestamp() where id=$1',[grant]);
  await client.query('set session authorization novalure_secretariat_booking_executor');
  assert.deepEqual(await hold(),{error:'NONCE_DENIED'},"revoked Hold authority denied");
  await client.query('rollback to savepoint revoked_hold');
  const holdNonce=randomUUID(),firstHold=await hold(grant,holdNonce);
  assert.equal(firstHold.claimed,true,"first synthetic Hold claim");
  assert.deepEqual(await hold(grant,holdNonce),{error:'NONCE_DENIED'},"Hold nonce replay denied");
  await client.query('savepoint hold_same_transaction');
  await assert.rejects(hold(),e=>e.code==='42501',"different Hold nonce cannot change transaction-bound context");
  await client.query('rollback to savepoint hold_same_transaction');
  assert.equal(await issue(grant,nonce),'NONCE_DENIED',"same nonce denied");
  await client.query('reset session authorization');
  const markerStage=await stage("message_policy");
  await client.query(markerStage.slice(markerStage.indexOf('end $guard$;')+'end $guard$;'.length));
  const insertBooking=async(coreKey,email)=>client.query(`insert into public.booking_reservations
    (id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,starts_at,ends_at,
     blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key,recipient_email)
    select gen_random_uuid(),workspace_id,organizer_id,'microsoft','teams',connection_id,connection_revision,calendar_id,
     title,starts_at,ends_at,starts_at,ends_at,'held',expires_at,'{}'::jsonb,'synthetic',$2,$3
    from public.crm_secretariat_hold_message_bindings where core_key=$1 returning id,secretariat_message_policy policy`,
    [firstHold.coreKey,coreKey,email]);
  await client.query('savepoint wrong_recipient');
  await assert.rejects(insertBooking(firstHold.coreKey,'other@example.invalid'),e=>e.code==='42501'&&e.message==='SECRETARIAT_MESSAGE_BINDING_MISMATCH');
  await client.query('rollback to savepoint wrong_recipient');
  const pilot=(await insertBooking(firstHold.coreKey,payloadFixture.email.toLowerCase())).rows[0];
  assert.equal(pilot.policy,'outlook_only');
  const normal=(await insertBooking(randomUUID(),payloadFixture.email.toLowerCase())).rows[0];
  assert.equal(normal.policy,'ordinary');
  const insertJob=(booking,kind)=>client.query(`insert into public.booking_message_jobs
    (workspace_id,organizer_id,booking_id,booking_version,kind,template_kind,language,scheduled_for,recipient_email,template)
    select workspace_id,organizer_id,id,1,$2,'confirmation','en',now(),recipient_email,'{}'::jsonb
    from public.booking_reservations where id=$1`,[booking,kind]);
  for(const kind of ['confirmation','reminder']){
    await client.query('savepoint blocked_job');
    await assert.rejects(insertJob(pilot.id,kind),e=>e.code==='42501'&&e.message==='SECRETARIAT_MESSAGE_JOB_DENIED');
    await client.query('rollback to savepoint blocked_job');
  }
  assert.equal((await insertJob(normal.id,'confirmation')).rowCount,1);
  const missing = (await client.query(`select a.attname from pg_attribute a where a.attrelid='public.booking_channel_sessions'::regclass
    and a.attname=any($1::text[]) and not has_column_privilege('crm_website_sales_metadata_owner',a.attrelid,a.attnum,'SELECT') order by a.attname`,
    [['id','token_hash','workspace_id','organizer_id','publication_id','publication_revision','assignment_id','binding_id','relation','channel','revoked_at','expires_at']])).rows.map(r=>r.attname);
  console.log(`synthetic status missing SELECT columns: ${missing.join(',') || 'none'}`);
  await client.query('set local role crm_website_sales_metadata_owner');
  console.log(`synthetic status session visible: ${(await client.query('select count(*)::int n from booking_channel_sessions where id=$1',[sessionId])).rows[0].n}`);
  await client.query('reset role');
  await client.query('set session authorization novalure_secretariat_booking_executor');
  assert.equal(await issue(),'REPLAY',"fresh nonce and same session reconciles to replay");
  await client.query("reset session authorization");
  const resultRows=(await client.query(`select
    (select count(*)::int from booking_channel_sessions where id=$1 and token_hash=$2) sessions,
    (select count(*)::int from crm_secretariat_booking_pilot_sessions where grant_id=$3 and session_id=$1) bindings,
    (select count(*)::int from crm_secretariat_booking_session_issuances where grant_id=$3 and session_id=$1 and operation_id=$4 and token_hash=$2) issuances,
    (select attempts from booking_channel_rate_buckets where publication_id=$5 and ip_hash=$6 and kind='session') attempts,
    (select count(*)::int from booking_channel_operations where session_id=$1 and action='hold') holds,
    (select count(*)::int from crm_secretariat_booking_claim_bindings where grant_id=$3 and action='hold') hold_bindings,
    (select attempts from booking_channel_rate_buckets where publication_id=$5 and ip_hash=$6 and kind='hold') hold_attempts,
    (select request_count from booking_channel_sessions where id=$1) request_count,
    (select hold_count from booking_channel_sessions where id=$1) hold_count`,[sessionId,tokenHash,grant,operationId,original.publication_id,rateHash])).rows[0];
  assert.deepEqual(resultRows,{sessions:1,bindings:1,issuances:1,attempts:12,holds:1,hold_bindings:1,hold_attempts:1,request_count:1,hold_count:1},"one Hold and no duplicate session or budget effects");
  await client.query("update crm_secretariat_booking_pilot_grants set revoked_at=clock_timestamp() where id=$1",[grant]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await issue(),'NONCE_DENIED',"revoked authority denied");
  await client.query("reset session authorization");
  assert.deepEqual((await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p
    where p.oid=any($1::oid[]) order by p.oid`,[existingFunctions.map(x=>x.oid)])).rows,existingFunctions,"existing function owners and ACLs unchanged");
  await client.query("rollback");
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)') is null missing")).rows[0].missing,true,"rollback removes test function");
  assert.equal((await client.query("select exists(select 1 from public.crm_secretariat_booking_pilot_grants where id=$1) or exists(select 1 from public.booking_channel_sessions where id=$2) survives",[grant,sessionId])).rows[0].survives,false,"rollback removes synthetic grant and session");
  assert.deepEqual((await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl,
      (select jsonb_agg(jsonb_build_array(a.attname,a.attacl) order by a.attnum) from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)) order by c.relname) profile
    from pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,'public.workspace_module_settings'::regclass,
      'public.booking_publications'::regclass,'public.booking_publication_assignments'::regclass,'public.booking_calendar_connections'::regclass,
      'public.booking_channel_sessions'::regclass,'public.booking_channel_rate_buckets'::regclass)`)).rows[0].profile,baseline,"rollback restores target owner, ACL and RLS");
  console.log(`PASS: staged synthetic Source→Organizer→Issuer and payload mapping, foreign project, nonce/session replay, revoked grant and rate limit; gate=${bodyHash}; scope=${scopeHash}; no real OIDC/MFA/provider proof`);
  }
} finally {
  if (concurrent) { try { await concurrent.query("rollback"); } catch {} await concurrent.end().catch(()=>{}); }
  if (client) { try { await client.query("rollback"); } catch {} await client.end().catch(()=>{}); }
  if (started) command(["-D",directory,"-m","fast","-t","15","-w","stop"]);
}
