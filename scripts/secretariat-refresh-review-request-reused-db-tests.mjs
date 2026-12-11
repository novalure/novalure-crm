import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
// All identities, grants, keys and requests here are synthetic. Signature and
// OIDC are intentionally not proven by this temporary test EXECUTE lease.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const dir=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
let started=false,client;
try {
 command(['-D',dir,'-l',path.join(dir,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const f=(await client.query(`select c.workspace_id,c.user_id owner_id,c.id connection_id,c.revision from public.booking_calendar_connections c
  where c.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and c.provider='microsoft' limit 1`)).rows[0];assert.ok(f);
 const a=(await client.query(`select id from public.workspace_users where workspace_id=$1 and id<>$2 limit 1`,[f.workspace_id,f.owner_id])).rows[0];assert.ok(a,'synthetic distinct service actor');
 const actor=a.id,attempt=randomUUID(),principal=randomUUID(),grant1=randomUUID(),grant2=randomUUID(),nonce=randomUUID();
 const publicKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64url');
 await client.query('begin');await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');
 async function stage(name,stop) {const s=await readFile('migrations/staged/studio_secretariat_booking_'+name+'.sql','utf8');if(stop)assert.equal(s.split(stop).length,2);await client.query(stop?s.replace(stop,'null;'):s);}
 await stage('reconnect_connection_rights');
 await stage('refresh_connection_read',"raise exception 'BOOKING_REFRESH_CONNECTION_NOT_QUALIFIED' using errcode='42501';");
 await stage('refresh_task_rights',"raise exception 'BOOKING_REFRESH_TASK_NOT_QUALIFIED' using errcode='42501';");
 await stage('reconnect_audit_rights');
 await stage('refresh_audit_rights',"raise exception 'BOOKING_REFRESH_AUDIT_NOT_QUALIFIED' using errcode='42501';");
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await stage('refresh_attempts',"raise exception 'BOOKING_REFRESH_ATTEMPT_NOT_QUALIFIED' using errcode='42501';");
 await stage('refresh_review_grants',"raise exception 'BOOKING_REFRESH_REVIEW_GRANT_NOT_QUALIFIED' using errcode='42501';");
 await stage('refresh_review_lock',"raise exception 'BOOKING_REFRESH_REVIEW_LOCK_NOT_QUALIFIED' using errcode='42501';");
 await client.query('savepoint request_member');await client.query('reset role');await client.query('reset session authorization');
 await client.query('create role synthetic_refresh_request_member nologin noinherit');await client.query('grant crm_booking_reconnect_writer_owner to synthetic_refresh_request_member with inherit false,set true');
 await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await assert.rejects(stage('refresh_review_request',"raise exception 'BOOKING_REFRESH_REVIEW_REQUEST_NOT_QUALIFIED' using errcode='42501';"),e=>e.code==='42501'&&e.message==='BOOKING_REFRESH_REVIEW_REQUEST_INSTALLER_DENIED');
 await client.query('rollback to savepoint request_member');
 await stage('refresh_review_request',"raise exception 'BOOKING_REFRESH_REVIEW_REQUEST_NOT_QUALIFIED' using errcode='42501';");
 await client.query(`insert into public.crm_secretariat_booking_refresh_attempts(id,workspace_id,organizer_id,connection_id,connection_revision,lease_until)
  values($1,$2,$3,$4,$5,clock_timestamp()+interval '4 minutes')`,[attempt,f.workspace_id,f.owner_id,f.connection_id,f.revision]);
 for (const id of [grant1,grant2]) await client.query(`insert into public.crm_secretariat_booking_refresh_review_grants
  (id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,attempt_id,review_public_key,not_before,expires_at)
  values($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,
  [id,f.workspace_id,principal,actor,f.owner_id,f.connection_id,attempt,publicKey]);
 await client.query('grant execute on function public.crm_booking_refresh_review_request(uuid,uuid,uuid,uuid,uuid,bigint,text,text) to novalure_secretariat_booking_executor');
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_secretariat_booking_executor');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[f.workspace_id,actor]);
 const exp=Math.floor(Date.now()/1000)+60;
 const call=async(g,n,p=principal,c=f.connection_id,at=attempt)=>{const bytes=JSON.stringify({action:'refresh_review',body:{connectionId:c,refreshAttemptId:at,reviewGrantId:g}});return (await client.query('select public.crm_booking_refresh_review_request($1,$2,$3,$4,$5,$6,$7,$8) val',[p,g,c,at,n,exp,publicKey,bytes])).rows[0].val;};
 const fail=async(fn)=>{await client.query('savepoint denied');await assert.rejects(fn,e=>e.code==='42501');await client.query('rollback to savepoint denied');};
 const first=await call(grant1,nonce);assert.equal(first.status,'CREATED');
 await fail(()=>call(grant1,nonce));await fail(()=>call(grant1,randomUUID(),randomUUID()));await fail(()=>call(grant1,randomUUID(),principal,randomUUID()));
 const replay=await call(grant1,randomUUID());assert.deepEqual(replay,{status:'REPLAY',taskId:first.taskId});
 const rotated=await call(grant2,randomUUID());assert.deepEqual(rotated,{status:'REPLAY',taskId:first.taskId});
 await client.query('reset session authorization');
 const counts=(await client.query(`select (select count(*)::int from public.tasks where id=$1) tasks,
 (select count(*)::int from public.audit_logs where entity_id=$1 and action='booking.calendar.refresh.review') audits`,[first.taskId])).rows[0];
 assert.deepEqual(counts,{tasks:1,audits:1});
 await client.query('savepoint closed');await client.query("update public.tasks set status='done' where id=$1",[first.taskId]);await client.query('set session authorization novalure_secretariat_booking_executor');
 await fail(()=>call(grant2,randomUUID()));await client.query('rollback to savepoint closed');
 await client.query('rollback');console.log('PASS: synthetic NOINHERIT+SET guard, review CREATED, nonce denial, replay/rotated grant same task and one audit, foreign scope and closed-task denial; rollback');
} finally {if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}if(started)command(['-D',dir,'-m','fast','-t','15','-w','stop']);}
