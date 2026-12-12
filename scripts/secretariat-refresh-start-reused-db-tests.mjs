import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl,dir=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const opt={host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000};
let started=false,client,other;
try {
 command(['-D',dir,'-l',path.join(dir,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client(opt);other=new Client(opt);await client.connect();await other.connect();
 await client.query('begin');
 const f=(await client.query(`select c.workspace_id,c.user_id owner_id,c.id connection_id,c.revision,encode(public.digest(convert_to(c.encrypted_tokens,'UTF8'),'sha256'),'hex') token_hash from public.booking_calendar_connections c
  where c.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and c.provider='microsoft' and c.status='connected' limit 1`)).rows[0];assert.ok(f);
 const principal=randomUUID(),actor=randomUUID(),grant=randomUUID(),grant2=randomUUID(),attempt=randomUUID(),nonce=randomUUID(),key=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64url');
 await client.query("update public.booking_calendar_connections set encrypted_tokens='synthetic-inert-test-value' where id=$1",[f.connection_id]);
 f.token_hash=(await client.query("select encode(public.digest(convert_to(encrypted_tokens,'UTF8'),'sha256'),'hex') value from public.booking_calendar_connections where id=$1",[f.connection_id])).rows[0].value;
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');await client.query('set session authorization neondb_owner');
 const stage=async name=>client.query(await readFile('migrations/staged/studio_secretariat_booking_'+name+'.sql','utf8'));
 await stage('reconnect_connection_rights');
 await stage('refresh_connection_read');
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');
 await client.query('set local role crm_booking_reconnect_writer_owner');
 for(const name of ['refresh_attempts','refresh_start_grants','refresh_start_lock','refresh_start','refresh_open_gate'])await stage(name);
 await client.query(`insert into public.crm_secretariat_booking_refresh_start_grants(id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,connection_revision,ciphertext_hash,start_public_key,not_before,expires_at)
 values($1,$2,$3,$4,$5,$6,$7,$9,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,[grant,f.workspace_id,principal,actor,f.owner_id,f.connection_id,f.revision,key,f.token_hash]);
 await client.query(`insert into public.crm_secretariat_booking_refresh_start_grants(id,workspace_id,principal_id,actor_user_id,organizer_id,connection_id,connection_revision,ciphertext_hash,start_public_key,not_before,expires_at)
 values($1,$2,$3,$4,$5,$6,$7,$9,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,[grant2,f.workspace_id,principal,actor,f.owner_id,f.connection_id,f.revision,key,f.token_hash]);
 await client.query('grant execute on function public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint) to novalure_secretariat_booking_executor');
 await client.query('grant execute on function public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text) to novalure_secretariat_booking_executor');
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_secretariat_booking_executor');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[f.workspace_id,actor]);
 const exp=Math.floor(Date.now()/1000)+(process.argv.includes('--short-proof')?30:120);
 const call=async(p=principal,c=f.connection_id,rev=f.revision,t=exp)=>(await client.query('select public.crm_booking_refresh_start_lock($1,$2,$3,$4,$5) k',[p,grant,c,rev,t])).rows[0].k;
 await client.query('savepoint good');assert.equal(await call(),key);assert.equal(await call(randomUUID()),null);assert.equal(await call(principal,randomUUID()),null);assert.equal(await call(principal,f.connection_id,Number(f.revision)+1),null);await client.query('rollback to savepoint good');
 await client.query('savepoint wait_expiry');const pid=(await client.query('select pg_backend_pid() pid')).rows[0].pid;
 await other.query('begin');await other.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${f.workspace_id}:${f.owner_id}`]);
 const pending=call(principal,f.connection_id,f.revision,Math.floor(Date.now()/1000)+2);let waiting=false;
 for(let n=0;n<40&&!waiting;n++){waiting=(await other.query("select wait_event_type='Lock' and wait_event='advisory' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;if(!waiting)await new Promise(r=>setTimeout(r,50));}
 assert.equal(waiting,true);await new Promise(r=>setTimeout(r,2200));await other.query('rollback');assert.equal(await pending,null);await client.query('rollback to savepoint wait_expiry');
 const start=async(g,n,id=attempt,conn=f.connection_id,revision=Number(f.revision))=>{
 const bytes=JSON.stringify({action:'refresh_start',body:{connectionId:conn,connectionRevision:revision,refreshAttemptId:id,startGrantId:g}});
 return (await client.query('select public.crm_booking_refresh_start($1,$2,$3,$4,$5,$6,$7,$8,$9) val',[principal,g,conn,id,revision,n,exp,key,bytes])).rows[0].val;};
 const created=await start(grant,nonce);assert.equal(created.status,'CREATED');assert.equal(created.attemptId,attempt);assert.match(created.validUntil,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);assert.ok(Date.parse(created.validUntil)>Date.now()&&Date.parse(created.validUntil)<=exp*1000);
 for(const [g,n,id,code] of [[grant,nonce,attempt,'42501'],[grant,randomUUID(),attempt,'23505'],[grant2,randomUUID(),randomUUID(),'23505']]){
  await client.query('savepoint duplicate_start');await assert.rejects(start(g,n,id),e=>e.code===code);await client.query('rollback to savepoint duplicate_start');
 }
 await client.query('reset session authorization');await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 const rows=(await client.query('select id,phase,lease_until from public.crm_secretariat_booking_refresh_attempts')).rows;assert.equal(rows.length,1);assert.equal(rows[0].id,attempt);assert.equal(rows[0].phase,'PENDING');
 assert.equal(Date.parse(created.validUntil),Math.min(exp*1000,rows[0].lease_until.getTime()));
 await client.query('reset role');await client.query('reset session authorization');await client.query('rollback');console.log('PASS: synthetic start CREATED, nonce/attempt/rotated grant denial, lock scope and advisory-wait expiry; rollback');
} finally {if(other){try{await other.query('rollback');}catch{}await other.end().catch(()=>{});}if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}if(started)command(['-D',dir,'-m','fast','-t','15','-w','stop']);}
