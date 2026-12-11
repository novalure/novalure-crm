import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only. This tests the data model, not a provider,
// token persistence, host authority, actual task, or concurrent transactions.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 await client.query('begin');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');
 await client.query('set local role crm_booking_reconnect_writer_owner');
 const source=await readFile('migrations/staged/studio_secretariat_booking_refresh_attempts.sql','utf8');
 const stop="raise exception 'BOOKING_REFRESH_ATTEMPT_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(source.split(stop).length,2);await client.query(source.replace(stop,'null;'));
 const workspace='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101',actor=randomUUID(),connection=randomUUID(),first=randomUUID(),reviewTask=randomUUID();
 const insert=async(id,conn=connection,lease="interval '5 minutes'")=>client.query(`insert into public.crm_secretariat_booking_refresh_attempts
   (id,workspace_id,organizer_id,connection_id,connection_revision,start_grant_id,start_principal_id,source_ciphertext_hash,lease_until)
   values($1,$2,$3,$4,1,$5,$6,$7,clock_timestamp()+${lease})`,[id,workspace,actor,conn,randomUUID(),randomUUID(),'a'.repeat(64)]);
 const denied=async(fn,code)=>{await client.query('savepoint refresh_denied');await assert.rejects(fn,e=>e.code===code);await client.query('rollback to savepoint refresh_denied');};
 await insert(first);
 await denied(()=>insert(randomUUID()),'23505');
 await denied(()=>client.query("update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW' where id=$1",[first]),'42501');
 await denied(()=>client.query("update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW',review_task_id=$2,source_ciphertext_hash=$3 where id=$1",[first,reviewTask,'b'.repeat(64)]),'42501');
 await client.query("update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW',review_task_id=$2 where id=$1",[first,reviewTask]);
 await denied(()=>insert(randomUUID()),'23505');
 await denied(()=>client.query("update public.crm_secretariat_booking_refresh_attempts set phase='RESOLVED',review_task_id=$2 where id=$1",[first,randomUUID()]),'42501');
 await client.query("update public.crm_secretariat_booking_refresh_attempts set phase='RESOLVED' where id=$1",[first]);
 assert.equal((await client.query('select review_task_id from public.crm_secretariat_booking_refresh_attempts where id=$1',[first])).rows[0].review_task_id,reviewTask);
 await insert(randomUUID());
 const expiredConnection=randomUUID(),expiredId=randomUUID();await insert(expiredId,expiredConnection,"interval '1 second'");
 await new Promise(resolve=>setTimeout(resolve,1300));await denied(()=>insert(randomUUID(),expiredConnection),'23505');
 await client.query("update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW',review_task_id=$2 where id=$1",[expiredId,randomUUID()]);
 await denied(()=>insert(randomUUID(),expiredConnection),'23505');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_refresh_attempts where id=$1',[expiredId]),'42501');
 await denied(()=>client.query('truncate public.crm_secretariat_booking_refresh_attempts'),'42501');
 const grantSource=await readFile('migrations/staged/studio_secretariat_booking_refresh_review_grants.sql','utf8');
 const grantStop="raise exception 'BOOKING_REFRESH_REVIEW_GRANT_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(grantSource.split(grantStop).length,2);await client.query(grantSource.replace(grantStop,'null;'));
 const reviewGrant=randomUUID(),nonce=randomUUID(),principal=randomUUID(),serviceActor=randomUUID();
 const grant=async(id,organizer=actor,conn=connection)=>client.query(`insert into public.crm_secretariat_booking_refresh_review_grants
   (id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,attempt_id,review_public_key,not_before,expires_at)
   values($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,
   [id,workspace,principal,serviceActor,organizer,conn,first,'A'.repeat(59)]);
 await grant(reviewGrant);
 await denied(()=>grant(randomUUID(),randomUUID()),'23503');await denied(()=>grant(randomUUID(),actor,randomUUID()),'23503');
 await client.query(`insert into public.crm_secretariat_booking_refresh_review_nonces(grant_id,nonce,request_hash,expires_at)
   values($1,$2,$3,clock_timestamp()+interval '1 minute')`,[reviewGrant,nonce,'a'.repeat(64)]);
 await denied(()=>client.query(`insert into public.crm_secretariat_booking_refresh_review_nonces(grant_id,nonce,request_hash,expires_at)
   values($1,$2,$3,clock_timestamp()+interval '1 minute')`,[reviewGrant,nonce,'a'.repeat(64)]),'23505');
 await denied(()=>client.query('update public.crm_secretariat_booking_refresh_review_nonces set request_hash=$3 where grant_id=$1 and nonce=$2',[reviewGrant,nonce,'b'.repeat(64)]),'42501');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_refresh_review_nonces where grant_id=$1 and nonce=$2',[reviewGrant,nonce]),'42501');
 await client.query('update public.crm_secretariat_booking_refresh_review_grants set revoked_at=clock_timestamp() where id=$1',[reviewGrant]);
 await denied(()=>client.query('update public.crm_secretariat_booking_refresh_review_grants set revoked_at=clock_timestamp() where id=$1',[reviewGrant]),'42501');
 const lockSource=await readFile('migrations/staged/studio_secretariat_booking_refresh_review_lock.sql','utf8');
 const lockStop="raise exception 'BOOKING_REFRESH_REVIEW_LOCK_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(lockSource.split(lockStop).length,2);
 await client.query('savepoint lock_member');await client.query('reset role');await client.query('reset session authorization');
 await client.query('create role synthetic_refresh_lock_probe nologin noinherit');
 await client.query('grant crm_booking_reconnect_writer_owner to synthetic_refresh_lock_probe with inherit false,set true');
 await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await assert.rejects(client.query(lockSource.replace(lockStop,'null;')),e=>e.code==='42501'&&e.message==='BOOKING_REFRESH_REVIEW_LOCK_INSTALLER_DENIED');
 await client.query('rollback to savepoint lock_member');
 await client.query(lockSource.replace(lockStop,'null;'));
 const lockGrant=randomUUID(),lockPublic=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64url');
 await client.query(`insert into public.crm_secretariat_booking_refresh_review_grants
   (id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,attempt_id,review_public_key,not_before,expires_at)
   values($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,
   [lockGrant,workspace,principal,serviceActor,actor,expiredConnection,expiredId,lockPublic]);
 const direct=(await client.query("select has_function_privilege('novalure_secretariat_booking_executor','public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint)','EXECUTE') allowed")).rows[0].allowed;
 assert.equal(direct,false,'no runtime EXECUTE on private lock');
 await client.query(`create function public.synthetic_test_refresh_review_lock(p_principal uuid,p_grant uuid,p_connection uuid,p_attempt uuid,p_expires bigint)
   returns text language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select public.crm_booking_refresh_review_lock(p_principal,p_grant,p_connection,p_attempt,p_expires) $fixture$`);
 await client.query('revoke all on function public.synthetic_test_refresh_review_lock(uuid,uuid,uuid,uuid,bigint) from public');
 await client.query('grant execute on function public.synthetic_test_refresh_review_lock(uuid,uuid,uuid,uuid,bigint) to novalure_secretariat_booking_executor');
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_secretariat_booking_executor');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[workspace,serviceActor]);
 const expires=Math.floor(Date.now()/1000)+60;
 const getKey=async(p=principal,c=expiredConnection,a=expiredId,t=expires)=>(await client.query('select public.synthetic_test_refresh_review_lock($1,$2,$3,$4,$5) k',[p,lockGrant,c,a,t])).rows[0].k;
 assert.equal(await getKey(),lockPublic);assert.equal(await getKey(randomUUID()),null);assert.equal(await getKey(principal,randomUUID()),null);
 assert.equal(await getKey(principal,expiredConnection,randomUUID()),null);assert.equal(await getKey(principal,expiredConnection,expiredId,0),null);
 await client.query('reset session authorization');await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query('update public.crm_secretariat_booking_refresh_review_grants set revoked_at=clock_timestamp() where id=$1',[lockGrant]);
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_secretariat_booking_executor');
 assert.equal(await getKey(),null,'revoked review grant must fail');
 await client.query('reset session authorization');await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query('reset role');
 const profile=(await client.query(`select c.relrowsecurity,c.relforcerowsecurity,
   has_table_privilege('novalure_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') app_access,
   has_table_privilege('novalure_tenant_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') tenant_access
   from pg_class c where c.oid='public.crm_secretariat_booking_refresh_attempts'::regclass`)).rows[0];
 assert.deepEqual(profile,{relrowsecurity:true,relforcerowsecurity:true,app_access:false,tenant_access:false});
 await client.query('rollback');
 console.log('PASS: synthetic refresh attempt/REVIEW, reviewgrant scope and nonce model; rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
