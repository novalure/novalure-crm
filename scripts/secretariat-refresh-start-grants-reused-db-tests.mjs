import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl,dir=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
let started=false,client;
try {
 command(['-D',dir,'-l',path.join(dir,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();await client.query('begin');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 async function stage(name,stop) {const s=await readFile('migrations/staged/studio_secretariat_booking_'+name+'.sql','utf8');assert.equal(s.split(stop).length,2);await client.query(s.replace(stop,'null;'));}
 await stage('refresh_attempts',"raise exception 'BOOKING_REFRESH_ATTEMPT_NOT_QUALIFIED' using errcode='42501';");
 await stage('refresh_start_grants',"raise exception 'BOOKING_REFRESH_START_GRANT_NOT_QUALIFIED' using errcode='42501';");
 const g=randomUUID(),nonce=randomUUID(),w='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101';
 await client.query(`insert into public.crm_secretariat_booking_refresh_start_grants(id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,connection_revision,start_public_key,not_before,expires_at)
 values($1,$2,$3,$4,$5,$6,1,$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,[g,w,randomUUID(),randomUUID(),randomUUID(),randomUUID(),'A'.repeat(59)]);
 await client.query('insert into public.crm_secretariat_booking_refresh_start_nonces(grant_id,nonce,request_hash,expires_at) values($1,$2,$3,clock_timestamp()+interval \'1 minute\')',[g,nonce,'a'.repeat(64)]);
 const denied=async(fn,code)=>{await client.query('savepoint deny');await assert.rejects(fn,e=>e.code===code);await client.query('rollback to savepoint deny');};
 await denied(()=>client.query('insert into public.crm_secretariat_booking_refresh_start_nonces(grant_id,nonce,request_hash,expires_at) values($1,$2,$3,clock_timestamp()+interval \'1 minute\')',[g,nonce,'a'.repeat(64)]),'23505');
 await denied(()=>client.query('update public.crm_secretariat_booking_refresh_start_nonces set request_hash=$3 where grant_id=$1 and nonce=$2',[g,nonce,'b'.repeat(64)]),'42501');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_refresh_start_grants where id=$1',[g]),'42501');
 await denied(()=>client.query('truncate public.crm_secretariat_booking_refresh_start_nonces'),'42501');
 await client.query('update public.crm_secretariat_booking_refresh_start_grants set revoked_at=clock_timestamp() where id=$1',[g]);
 await denied(()=>client.query('update public.crm_secretariat_booking_refresh_start_grants set revoked_at=null where id=$1',[g]),'42501');
 await client.query('reset role');const profile=(await client.query(`select count(*)::int n,bool_and(relrowsecurity and relforcerowsecurity) rls,
 bool_and(not has_table_privilege('novalure_secretariat_booking_executor',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) no_executor
 from pg_class c where c.oid in ('public.crm_secretariat_booking_refresh_start_grants'::regclass,'public.crm_secretariat_booking_refresh_start_nonces'::regclass)`)).rows[0];assert.deepEqual(profile,{n:2,rls:true,no_executor:true});
 await client.query('rollback');console.log('PASS: synthetic start grant/nonce model, RLS/ACL, immutability, uniqueness and revocation; rollback');
} finally {if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}if(started)command(['-D',dir,'-m','fast','-t','15','-w','stop']);}
