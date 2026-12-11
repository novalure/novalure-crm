import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only; temporary test role/function and rows are
// rolled back. This is not a real cookie, MFA, OIDC or reconnect proof.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const options={host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000};
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
let started=false,client,concurrent;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client(options);concurrent=new Client(options);await client.connect();await concurrent.connect();
 const profile=(await client.query(`select c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) owner
   from pg_class c where c.oid in ('public.workspaces'::regclass,'public.workspace_users'::regclass,'public.auth_identities'::regclass,
   'public.auth_sessions'::regclass,'public.workspace_module_settings'::regclass)`)).rows;
 assert.equal(profile.length,5);assert.ok(profile.every(row=>row.owner==='neondb_owner'&&!row.relrowsecurity&&!row.relforcerowsecurity),'synthetic common-owner/RLS-off profile');
 const fixture=(await client.query(`select u.workspace_id,u.id actor_id,u.auth_identity_id identity_id,c.id connection_id,c.revision from public.workspace_users u join public.booking_calendar_connections c on c.workspace_id=u.workspace_id and c.user_id=u.id and c.provider='microsoft'
   join public.auth_identities i on i.id=u.auth_identity_id join public.workspaces w on w.id=u.workspace_id
   join public.workspace_module_settings m on m.workspace_id=u.workspace_id and m.module_key='calendar'
   where u.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and u.status='active'
   and u.role in ('owner','admin','agent') and u.product_role='platform_admin' and i.identity_purpose='human'
   and i.credential_state='active' and i.disabled_at is null and w.operating_model='novalure_internal' and m.enabled limit 1`)).rows[0];
 assert.ok(fixture,'active synthetic human organizer required');
 await client.query('begin');await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 const sessionId=randomUUID(),attemptId=randomUUID(),taskId=randomUUID();
 await client.query(`insert into public.tasks(id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose) values($1,$2,$3,null,null,null,'Kalenderverbindung prüfen',jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',$4::text)),'NOVALURE_INTERNAL','secretariat_booking_refresh_review')`,[taskId,fixture.workspace_id,fixture.actor_id,attemptId]);
 await client.query(`insert into public.auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
   values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '10 minutes')`,[sessionId,hash(),fixture.identity_id,fixture.actor_id,fixture.workspace_id]);
 await client.query('set session authorization neondb_owner');
 const gateStage=(await readFile('migrations/staged/studio_secretariat_booking_refresh_owner_session_gate.sql','utf8')).replace(" raise exception 'BOOKING_REFRESH_OWNER_SESSION_NOT_QUALIFIED' using errcode='42501';",'');
 await client.query(gateStage);
 const loadOwnerStage=async(file,stop)=>{const src=await readFile('migrations/staged/studio_secretariat_booking_'+file+'.sql','utf8');if(stop)assert.equal(src.split(stop).length,2);await client.query(stop?src.replace(stop,'null;'):src);};
 await loadOwnerStage('reconnect_connection_rights');
 await loadOwnerStage('refresh_connection_read',"raise exception 'BOOKING_REFRESH_CONNECTION_NOT_QUALIFIED' using errcode='42501';");
 await loadOwnerStage('refresh_task_rights',"raise exception 'BOOKING_REFRESH_TASK_NOT_QUALIFIED' using errcode='42501';");
 const listStage=(await readFile('migrations/staged/studio_secretariat_booking_refresh_owner_list.sql','utf8')).replace(" raise exception 'BOOKING_REFRESH_OWNER_LIST_NOT_QUALIFIED' using errcode='42501';",'');
 const attemptStage=(await readFile('migrations/staged/studio_secretariat_booking_refresh_attempts.sql','utf8')).replace(" raise exception 'BOOKING_REFRESH_ATTEMPT_NOT_QUALIFIED' using errcode='42501';",'');
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');
 await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(attemptStage);
 await client.query(`insert into public.crm_secretariat_booking_refresh_attempts(id,workspace_id,organizer_id,connection_id,connection_revision,lease_until) values($1,$2,$3,$4,$5,clock_timestamp()+interval '4 minutes')`,[attemptId,fixture.workspace_id,fixture.actor_id,fixture.connection_id,fixture.revision]);
 await client.query("update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW',review_task_id=$2 where id=$1",[attemptId,taskId]);
 await client.query('reset role');
 for (const tamper of [
   gateStage.slice(gateStage.indexOf('create function'),gateStage.indexOf('revoke all on function')).replace('create function','create or replace function').replace("u.status='active'","u.status='inactive'"),
   "grant execute on function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) to public",
   "alter function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) stable",
 ]) {
   await client.query('savepoint tamper');await client.query(tamper);await client.query('set local role crm_booking_reconnect_writer_owner');
   await assert.rejects(client.query(listStage),e=>e.code==='42501'&&e.message==='BOOKING_REFRESH_OWNER_LIST_INSTALLER_DENIED');
   await client.query('rollback to savepoint tamper');
 }
 await client.query('set local role crm_booking_reconnect_writer_owner');await client.query(listStage);
 const envelopeSrc=await readFile('migrations/staged/studio_secretariat_booking_refresh_owner_envelope.sql','utf8');
 const envelopeStop="raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(envelopeSrc.split(envelopeStop).length,2);
 const installEnvelope=envelopeSrc.replace(envelopeStop,'null;');
 const badList=listStage.slice(listStage.indexOf('create function'),listStage.indexOf('revoke all on function')).replace('create function','create or replace function').replace("t.status='open'","t.status='closed'");
 const badGate=gateStage.slice(gateStage.indexOf('create function'),gateStage.indexOf('revoke all on function')).replace('create function','create or replace function').replace("u.status='active'","u.status='inactive'");
 for(const [tamper,asOwner] of [[badList,false],["grant execute on function public.crm_booking_refresh_owner_list(uuid,uuid,uuid) to public",false],[badGate,true],["grant execute on function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) to public",true]]) {
  await client.query('savepoint envelope_tamper');if(asOwner)await client.query('reset role');await client.query(tamper);if(asOwner)await client.query('set local role crm_booking_reconnect_writer_owner');
  await assert.rejects(client.query(installEnvelope),e=>e.code==='42501'&&e.message==='BOOKING_REFRESH_OWNER_ENVELOPE_INSTALLER_DENIED');await client.query('rollback to savepoint envelope_tamper');
 }
 await client.query(installEnvelope);
 await client.query('grant execute on function public.crm_booking_refresh_owner_list_envelope(uuid,uuid,uuid) to novalure_app');
 await client.query('grant execute on function public.crm_booking_refresh_owner_list(uuid,uuid,uuid) to novalure_app');
 await client.query(`create function public.synthetic_test_refresh_list(p_workspace uuid,p_actor uuid,p_session uuid) returns integer
   language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select count(*)::int from public.crm_booking_refresh_owner_list(p_workspace,p_actor,p_session) $fixture$`);
 await client.query('revoke all on function public.synthetic_test_refresh_list(uuid,uuid,uuid) from public');
 await client.query('grant execute on function public.synthetic_test_refresh_list(uuid,uuid,uuid) to novalure_app');
 await client.query(`create function public.synthetic_test_reconnect_personal(p_workspace uuid,p_actor uuid,p_session uuid) returns boolean
   language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select public.crm_booking_refresh_owner_session_gate(p_workspace,p_actor,p_session) is not null $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_personal(uuid,uuid,uuid) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_personal(uuid,uuid,uuid) to novalure_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 const acl=(await client.query(`select has_function_privilege('novalure_app','public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)','EXECUTE') app,
   has_function_privilege('novalure_tenant_app','public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)','EXECUTE') tenant,
   has_function_privilege('crm_booking_reconnect_writer_owner','public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)','EXECUTE') writer`)).rows[0];
 assert.deepEqual(acl,{app:false,tenant:false,writer:true});
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[fixture.workspace_id,fixture.actor_id]);
 const gate=async(ws=fixture.workspace_id,actor=fixture.actor_id,session=sessionId)=>(await client.query('select public.synthetic_test_reconnect_personal($1,$2,$3) ok',[ws,actor,session])).rows[0].ok;
 await client.query('savepoint positive');assert.equal(await gate(),true);const items=(await client.query('select * from public.crm_booking_refresh_owner_list($1,$2,$3)',[fixture.workspace_id,fixture.actor_id,sessionId])).rows;assert.equal(items.length,1);assert.equal(items[0].task_id,taskId);assert.equal(items[0].connection_id,fixture.connection_id);assert.equal(items[0].refresh_attempt_id,attemptId);assert.ok(items[0].valid_until instanceof Date&&items[0].valid_until>Date.now());
 const envelope=(await client.query('select public.crm_booking_refresh_owner_list_envelope($1,$2,$3) val',[fixture.workspace_id,fixture.actor_id,sessionId])).rows[0].val;
 assert.equal(envelope.items.length,1);assert.equal(envelope.items[0].taskId,taskId);assert.match(envelope.validUntil,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);assert.equal(Date.parse(envelope.validUntil),items[0].valid_until.getTime());
 await client.query('savepoint foreign_owner');await assert.rejects(client.query('select * from public.crm_booking_refresh_owner_list($1,$2,$3)',[fixture.workspace_id,randomUUID(),sessionId]),e=>e.code==='42501');await client.query('rollback to savepoint foreign_owner');
 await client.query('savepoint foreign_workspace');await assert.rejects(client.query('select * from public.crm_booking_refresh_owner_list($1,$2,$3)',[randomUUID(),fixture.actor_id,sessionId]),e=>e.code==='42501');await client.query('rollback to savepoint foreign_workspace');
 await client.query('savepoint closed_task');await client.query('reset session authorization');await client.query("update public.tasks set status='done' where id=$1",[taskId]);await client.query('set session authorization novalure_app');assert.equal((await client.query('select * from public.crm_booking_refresh_owner_list($1,$2,$3)',[fixture.workspace_id,fixture.actor_id,sessionId])).rows.length,0);
 const emptyEnvelope=(await client.query('select public.crm_booking_refresh_owner_list_envelope($1,$2,$3) val',[fixture.workspace_id,fixture.actor_id,sessionId])).rows[0].val;assert.deepEqual(emptyEnvelope.items,[]);assert.equal(emptyEnvelope.validUntil,envelope.validUntil);await client.query('rollback to savepoint closed_task');assert.equal(await gate(randomUUID()),false);
 assert.equal(await gate(fixture.workspace_id,randomUUID()),false);assert.equal(await gate(fixture.workspace_id,fixture.actor_id,randomUUID()),false);
 await client.query('rollback to savepoint positive');
 for(const [sql,params] of [
   ["update public.workspace_users set product_role='team_member' where id=$1",[fixture.actor_id]],
   ["update public.auth_sessions set revoked_at=clock_timestamp(),revoked_reason='synthetic test' where id=$1",[sessionId]],
   ["update public.auth_identities set disabled_at=clock_timestamp() where id=$1",[fixture.identity_id]],
   ["update public.workspaces set operating_model='self_service_customer' where id=$1",[fixture.workspace_id]],
   ['alter table public.auth_identities enable row level security',[]],
 ]) {
   await client.query('savepoint changed_personal');await client.query('reset session authorization');await client.query(sql,params);
   await client.query('set session authorization novalure_app');assert.equal(await gate(),false);
   await client.query('rollback to savepoint changed_personal');
 }
 await client.query('savepoint personal_wait');await client.query('reset session authorization');
 const shortSession=randomUUID();await client.query(`insert into public.auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
   values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '3 seconds')`,[shortSession,hash(),fixture.identity_id,fixture.actor_id,fixture.workspace_id]);
 const pid=(await client.query('select pg_backend_pid() pid')).rows[0].pid;
 await concurrent.query('begin');await concurrent.query('select id from public.auth_identities where id=$1 for no key update',[fixture.identity_id]);
 await client.query('set session authorization novalure_app');const pending=gate(fixture.workspace_id,fixture.actor_id,shortSession);
 let waited=false;for(let n=0;n<40&&!waited;n++){
   waited=(await concurrent.query("select wait_event_type='Lock' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
   if(!waited)await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.equal(waited,true,'personal Gate must actually wait on the identity row');
 await new Promise(resolve=>setTimeout(resolve,3200));await concurrent.query('rollback');assert.equal(await pending,false);
 await client.query('rollback to savepoint personal_wait');await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query("select to_regprocedure('public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic populated/empty envelope, tampered bodies/ACL denials, scoped task/connection and expiry format; rollback');
} finally {
 if(concurrent){try{await concurrent.query('rollback');}catch{}await concurrent.end().catch(()=>{});}
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
