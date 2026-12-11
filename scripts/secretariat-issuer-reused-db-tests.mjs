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
      where u.product_role='platform_admin' and u.role in('owner','admin') and g.appointment_kind='teams' limit 1`)).rows[0];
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
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid,'owner_user_id',$4::uuid,'owner_identity_id',$5::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [original.grant_id,grant,decision,original.organizer_id,original.auth_identity_id]);
  const foreignGrant = randomUUID(), foreignDecision = randomUUID();
  await copy("crm_secretariat_booking_pilot_grants", grant, {id:foreignGrant,project_id:randomUUID(),decision_id:foreignDecision,delegation_public_key:key()});
  await client.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`, [grant,foreignGrant,foreignDecision]);
  await client.query(`update public.booking_publications set enabled=true,config=jsonb_set(config,'{channels}',coalesce(config->'channels','{}'::jsonb)||'{"chat":true}'::jsonb,true) where id=$1`,[original.publication_id]);
  await client.query(`insert into booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts) values($1,$2,'session',clock_timestamp(),12)`,[original.publication_id,rateHash]);
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await sql("scope"));
  await client.query("reset role");
  await client.query(await sql("gate"));
  const sessionId=randomUUID(), operationId=randomUUID(), tokenHash=hex();
  // Only the two pre-existing booking readers and recovery SELECT use
  // supplemental test policies; actual issuer INSERT/budget stage follows.
  for (const [table,id] of [["booking_publication_assignments",original.appointment_type_id],["booking_calendar_connections",original.connection_id]]) {
    await client.query(`grant select,update(id) on public.${table} to crm_website_sales_metadata_owner`);
    await client.query(`create policy synthetic_issuer_fixture on public.${table} for all to crm_website_sales_metadata_owner using(id='${id}'::uuid) with check(false)`);
  }
  await client.query("grant select,update(id) on public.booking_channel_sessions to crm_website_sales_metadata_owner");
  await client.query(`create policy synthetic_issuer_read on public.booking_channel_sessions for select to crm_website_sales_metadata_owner using(id='${sessionId}'::uuid)`);
  await client.query(`create policy synthetic_issuer_lock on public.booking_channel_sessions for update to crm_website_sales_metadata_owner using(id='${sessionId}'::uuid) with check(false)`);
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await stage("executor_organizer"));
  await client.query(await stage("session_status"));
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_registry.sql","utf8"));
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_owner_scope.sql","utf8"));
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_owner_scope_acl.sql","utf8"));
  await client.query("reset role");
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_owner_gate.sql","utf8"));
  // Synthetic purpose-scoped test rights only; all are rolled back.
  await client.query("grant select,insert,update(id) on public.tasks to crm_website_sales_metadata_owner");
  await client.query("grant select,insert on public.crm_command_receipts to crm_website_sales_metadata_owner");
  await client.query("grant insert on public.audit_logs to crm_website_sales_metadata_owner");
  await client.query(`create policy synthetic_review_task_select on public.tasks for select to crm_website_sales_metadata_owner
    using(workspace_id='${original.workspace_id}'::uuid and data_purpose='secretariat_session_review')`);
  await client.query(`create policy synthetic_review_task_insert on public.tasks for insert to crm_website_sales_metadata_owner
    with check(workspace_id='${original.workspace_id}'::uuid and data_purpose='secretariat_session_review' and contact_id is null and lead_id is null)`);
  await client.query(`create policy synthetic_review_task_lock on public.tasks for update to crm_website_sales_metadata_owner
    using(workspace_id='${original.workspace_id}'::uuid and data_purpose='secretariat_session_review') with check(false)`);
  await client.query(`create policy synthetic_review_receipt_select on public.crm_command_receipts for select to crm_website_sales_metadata_owner
    using(workspace_id='${original.workspace_id}'::uuid and operation='secretariat.session.review' and data_purpose='secretariat_session_review')`);
  await client.query(`create policy synthetic_review_receipt_insert on public.crm_command_receipts for insert to crm_website_sales_metadata_owner
    with check(workspace_id='${original.workspace_id}'::uuid and operation='secretariat.session.review' and data_purpose='secretariat_session_review')`);
  await client.query(`create policy synthetic_review_audit_insert on public.audit_logs for insert to crm_website_sales_metadata_owner
    with check(workspace_id='${original.workspace_id}'::uuid and action='secretariat.session.review')`);
  await client.query(await stage("session_issuer_rights"));
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await stage("session_issue"));
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_task.sql","utf8"));
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_lock.sql","utf8"));
  await client.query("reset role");
  const bodyHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const scopeHash = (await client.query(`select encode(digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') hash
    from pg_proc p where p.oid='public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)'::regprocedure`)).rows[0].hash;
  const gate = "public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)";
  const scope = "public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)";
  const organizer = "public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)";
  const issuer = "public.crm_secretariat_booking_executor_issue_session(uuid,uuid,text,uuid,text,uuid,uuid,text,text)";
  const reviewTask = "public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text)";
  const reviewLock = "public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid)";
  for (const fn of [gate, scope, organizer, issuer, reviewTask, reviewLock]) for (const role of ["novalure_app","novalure_tenant_app","novalure_secretariat_booking_executor"])
    assert.equal((await client.query("select has_function_privilege($1,$2::regprocedure,'execute') allowed", [role,fn])).rows[0].allowed, false, `${role}: direct EXECUTE denied`);
  for (const fn of [gate, scope, organizer, issuer, reviewTask, reviewLock])
    assert.equal((await client.query("select exists(select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') allowed", [fn])).rows[0].allowed,false,"PUBLIC EXECUTE denied");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(`create function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) returns text
    language plpgsql volatile security definer set search_path=pg_catalog,public as $test$
    begin
      if public.crm_secretariat_booking_executor_consume($2,$3,encode(public.digest(convert_to($5,'UTF8'),'sha256'),'hex'),$4,$9,$1) is not true then return 'NONCE_DENIED';end if;
      return public.crm_secretariat_booking_executor_issue_session($1,$2,$3,$4,$5,$6,$7,$8,'${rateHash}');
    end $test$`);
  await client.query("revoke all on function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) from public");
  await client.query("grant execute on function public.synthetic_test_issue(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) to novalure_secretariat_booking_executor");
  await client.query(`create function public.synthetic_test_review_owner(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) returns boolean
    language sql volatile security definer set search_path=pg_catalog,public as $test$
    select public.crm_secretariat_session_review_owner_gate($1,$2,$3,$4,$5,$6,$7,$8) $test$`);
  await client.query("revoke all on function public.synthetic_test_review_owner(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) from public");
  await client.query("grant execute on function public.synthetic_test_review_owner(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) to novalure_secretariat_booking_executor");
  await client.query(`create function public.synthetic_test_review_lock(uuid,uuid,uuid,text,uuid,uuid) returns text
    language sql volatile security definer set search_path=pg_catalog,public as $test$
    select public.crm_secretariat_session_review_lock($1,$2,$3,$4,$5,$6) $test$`);
  await client.query("revoke all on function public.synthetic_test_review_lock(uuid,uuid,uuid,text,uuid,uuid) from public");
  await client.query("grant execute on function public.synthetic_test_review_lock(uuid,uuid,uuid,text,uuid,uuid) to novalure_secretariat_booking_executor");
  await client.query(`create function public.synthetic_test_review_task(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text) returns jsonb
    language sql volatile security definer set search_path=pg_catalog,public as $test$
    select public.crm_secretariat_session_review_request($1,$2,$3,$4,$5,$6,$7,$8,$9) $test$`);
  await client.query("revoke all on function public.synthetic_test_review_task(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text) from public");
  await client.query("grant execute on function public.synthetic_test_review_task(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text) to novalure_secretariat_booking_executor");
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
  const request = JSON.stringify({action:'session',body:{operationId,sessionId,tokenHash}});
  const expires = Math.floor(Date.now()/1000)+120;
  const issue = async (g=grant,nonce=randomUUID()) => (await client.query("select public.synthetic_test_issue($1,$2,$3,$4,$5,$6,$7,$8,$9) result",[principal,g,original.decision_hash,nonce,request,operationId,sessionId,tokenHash,expires])).rows[0].result;
  assert.equal(await issue(foreignGrant),'NONCE_DENIED',"foreign project denied by real Source");
  await client.query('savepoint budget_limit');
  await assert.rejects(issue(),e=>e.code==='42501',"existing 12-use bucket denies a thirteenth session");
  await client.query('rollback to savepoint budget_limit');
  await client.query('reset session authorization');
  assert.equal((await client.query("select attempts from booking_channel_rate_buckets where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash])).rows[0].attempts,12,"denied attempt rolled back");
  await client.query("update booking_channel_rate_buckets set attempts=11 where publication_id=$1 and ip_hash=$2 and kind='session'",[original.publication_id,rateHash]);
  await client.query('set session authorization novalure_secretariat_booking_executor');
  const nonce=randomUUID();
  assert.equal(await issue(grant,nonce),'CREATED',"synthetic valid Source, organizer and session issue");
  assert.equal(await issue(grant,nonce),'NONCE_DENIED',"same nonce denied");
  assert.equal(await issue(),'REPLAY',"fresh nonce and same session reconciles to replay");
  await client.query("reset session authorization");
  const resultRows=(await client.query(`select
    (select count(*)::int from booking_channel_sessions where id=$1 and token_hash=$2) sessions,
    (select count(*)::int from crm_secretariat_booking_pilot_sessions where grant_id=$3 and session_id=$1) bindings,
    (select count(*)::int from crm_secretariat_booking_session_issuances where grant_id=$3 and session_id=$1 and operation_id=$4 and token_hash=$2) issuances,
    (select attempts from booking_channel_rate_buckets where publication_id=$5 and ip_hash=$6 and kind='session') attempts`,[sessionId,tokenHash,grant,operationId,original.publication_id,rateHash])).rows[0];
  assert.deepEqual(resultRows,{sessions:1,bindings:1,issuances:1,attempts:12},"replay must not duplicate session, binding, issuance or budget");
  const reviewGrant=randomUUID(),reviewPublicKey=key();
  await client.query(`insert into public.crm_secretariat_session_review_grants
    (id,booking_grant_id,principal_id,decision_hash,session_id,operation_id,review_public_key,not_before,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '2 minutes')`,
    [reviewGrant,grant,principal,original.decision_hash,sessionId,operationId,reviewPublicKey]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  const lock=async id=>(await client.query("select public.synthetic_test_review_lock($1,$2,$3,$4,$5,$6) key",
    [principal,id,grant,original.decision_hash,sessionId,operationId])).rows[0].key;
  assert.equal(await lock(reviewGrant),reviewPublicKey,"exact registered review key locked");
  assert.equal(await lock(randomUUID()),null,"foreign review authority denied");
  const review=async (id=reviewGrant,owner=original.organizer_id,identity=original.auth_identity_id,session=sessionId) =>
    (await client.query("select public.synthetic_test_review_owner($1,$2,$3,$4,$5,$6,$7,$8) allowed",
      [principal,id,grant,original.decision_hash,session,operationId,owner,identity])).rows[0].allowed;
  assert.equal(await review(),true,"synthetic current owner and exact session accepted by owner gate");
  assert.equal(await review(reviewGrant,original.organizer_id,randomUUID()),false,"different identity denied");
  assert.equal(await review(reviewGrant,original.organizer_id,original.auth_identity_id,randomUUID()),false,"different session denied");
  const reviewRequest=JSON.stringify({action:'session_review',body:{operationId,reviewGrantId:reviewGrant,sessionId}});
  const reviewNonce=randomUUID();
  const runReviewTask=async n=>(await client.query("select public.synthetic_test_review_task($1,$2,$3,$4,$5,$6,$7,$8,$9) result",
    [principal,reviewGrant,grant,original.decision_hash,sessionId,operationId,n,expires,reviewRequest])).rows[0].result;
  // Adversarial fixture only: even a mistaken temporary SET grant must not
  // let the executor invoke the task while ordinary triggers are suppressed.
  await client.query("reset session authorization");await client.query("savepoint review_replication_probe");
  await client.query("grant set on parameter session_replication_role to novalure_secretariat_booking_executor");
  await client.query("set session authorization novalure_secretariat_booking_executor");
  await client.query("set local session_replication_role='replica'");
  await assert.rejects(runReviewTask(randomUUID()),e=>e.code==='42501');
  await client.query("rollback to savepoint review_replication_probe");await client.query("release savepoint review_replication_probe");
  await client.query("set session authorization novalure_secretariat_booking_executor");
  const created=await runReviewTask(reviewNonce);assert.equal(created.status,'CREATED');
  await client.query("savepoint review_nonce_replay");
  await assert.rejects(runReviewTask(reviewNonce),e=>e.code==='42501');
  await client.query("rollback to savepoint review_nonce_replay");await client.query("release savepoint review_nonce_replay");
  const replay=await runReviewTask(randomUUID());assert.deepEqual(replay,{status:'REPLAY',taskId:created.taskId});
  await client.query("reset session authorization");
  const rotatedReview=randomUUID();
  await client.query(`insert into public.crm_secretariat_session_review_grants
    (id,booking_grant_id,principal_id,decision_hash,session_id,operation_id,review_public_key,not_before,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '2 minutes')`,
    [rotatedReview,grant,principal,original.decision_hash,sessionId,operationId,key()]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  const rotatedRequest=JSON.stringify({action:'session_review',body:{operationId,reviewGrantId:rotatedReview,sessionId}});
  const rotated=(await client.query("select public.synthetic_test_review_task($1,$2,$3,$4,$5,$6,$7,$8,$9) result",
    [principal,rotatedReview,grant,original.decision_hash,sessionId,operationId,randomUUID(),expires,rotatedRequest])).rows[0].result;
  assert.deepEqual(rotated,{status:'REPLAY',taskId:created.taskId},"review grant rotation cannot duplicate the semantic task");
  await client.query("reset session authorization");
  const bookingKey=(await client.query("select delegation_public_key from public.crm_secretariat_booking_pilot_grants where id=$1",[grant])).rows[0].delegation_public_key;
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const altKey=bookingKey.slice(0,-1)+alphabet[alphabet.indexOf(bookingKey.at(-1))^1];
  assert.notEqual(altKey,bookingKey);assert.deepEqual(Buffer.from(altKey,"base64url"),Buffer.from(bookingKey,"base64url"));
  const noncanonicalReview=randomUUID();
  await client.query(`insert into public.crm_secretariat_session_review_grants
    (id,booking_grant_id,principal_id,decision_hash,session_id,operation_id,review_public_key,not_before,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '2 minutes')`,
    [noncanonicalReview,grant,principal,original.decision_hash,sessionId,operationId,altKey]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  await client.query("savepoint noncanonical_review_key");
  await assert.rejects(client.query("select public.synthetic_test_review_task($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [principal,noncanonicalReview,grant,original.decision_hash,sessionId,operationId,randomUUID(),expires,
      JSON.stringify({action:'session_review',body:{operationId,reviewGrantId:noncanonicalReview,sessionId}})]),e=>e.code==='42501');
  await client.query("rollback to savepoint noncanonical_review_key");await client.query("release savepoint noncanonical_review_key");
  await client.query("reset session authorization");
  const reviewCounts=(await client.query(`select
    (select count(*)::int from public.tasks where id=$1 and owner_user_id=$2 and contact_id is null and lead_id is null
      and data_purpose='secretariat_session_review') tasks,
    (select count(*)::int from public.crm_command_receipts where resource_id=$3 and operation='secretariat.session.review') receipts,
    (select count(*)::int from public.audit_logs where entity_id=$1 and action='secretariat.session.review') audits`,
    [created.taskId,original.organizer_id,sessionId])).rows[0];
  assert.deepEqual(reviewCounts,{tasks:1,receipts:1,audits:1});
  await client.query("update public.crm_secretariat_session_review_grants set revoked_at=clock_timestamp() where id=$1",[reviewGrant]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await review(),false,"revoked review grant denied");
  assert.equal(await lock(reviewGrant),null,"revoked review key denied");
  await client.query("reset session authorization");
  await client.query("update crm_secretariat_booking_pilot_grants set revoked_at=clock_timestamp() where id=$1",[grant]);
  await client.query("set session authorization novalure_secretariat_booking_executor");
  assert.equal(await issue(),'NONCE_DENIED',"revoked authority denied");
  await client.query("reset session authorization");
  assert.deepEqual((await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p
    where p.oid=any($1::oid[]) order by p.oid`,[existingFunctions.map(x=>x.oid)])).rows,existingFunctions,"existing function owners and ACLs unchanged");
  await client.query("rollback");
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)') is null missing")).rows[0].missing,true,"rollback removes test function");
  assert.equal((await client.query("select exists(select 1 from public.crm_secretariat_booking_pilot_grants where id=$1) or exists(select 1 from public.booking_channel_sessions where id=$2) survives",[grant,sessionId])).rows[0].survives,false,"rollback removes synthetic grant and session");
  assert.deepEqual((await client.query(`select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl) order by c.relname) profile
    from pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,'public.workspace_module_settings'::regclass,
      'public.booking_publications'::regclass,'public.booking_publication_assignments'::regclass,'public.booking_calendar_connections'::regclass,
      'public.booking_channel_sessions'::regclass,'public.booking_channel_rate_buckets'::regclass)`)).rows[0].profile,baseline,"rollback restores target owner, ACL and RLS");
  console.log(`PASS: synthetic Source→Issuer and Recovery owner/task CREATED→REPLAY, nonce replay denied, one task/receipt/audit; gate=${bodyHash}; scope=${scopeHash}; test-only ACLs, no real OIDC/MFA/provider proof`);
} finally {
  if (concurrent) { try { await concurrent.query("rollback"); } catch {} await concurrent.end().catch(()=>{}); }
  if (client) { try { await client.query("rollback"); } catch {} await client.end().catch(()=>{}); }
  if (started) command(["-D",directory,"-m","fast","-t","15","-w","stop"]);
}
