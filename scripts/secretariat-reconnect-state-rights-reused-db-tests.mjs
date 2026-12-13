import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only; no real OAuth state, credential, provider
// or permanent changes. GUC-scoped visibility does not authenticate a user.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const digest=()=>randomBytes(32).toString('hex');
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const fixture=(await client.query(`select workspace_id,user_id from public.booking_calendar_connections
   where workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid limit 1`)).rows[0];assert.ok(fixture);
 const state=digest(),other=digest();await client.query('begin');
 for(const value of [state,other])await client.query(`insert into public.booking_oauth_authorization_states
   (state_hash,nonce_hash,provider,workspace_id,user_id,return_to,code_verifier_encrypted,expires_at)
   values($1,$2,'microsoft',$3,$4,'/booking','synthetic-ciphertext',clock_timestamp()+interval '10 minutes')`,[value,digest(),fixture.workspace_id,fixture.user_id]);
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');
 await client.query(await readFile('migrations/staged/studio_secretariat_booking_reconnect_state_rights.sql','utf8'));
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(`create function public.synthetic_test_reconnect_state(p_hash text,p_consume boolean) returns integer
   language plpgsql volatile security definer set search_path=pg_catalog,public as $fixture$
   declare n integer;begin if p_consume then update public.booking_oauth_authorization_states set consumed_at=clock_timestamp() where state_hash=p_hash;
     get diagnostics n=row_count;return n;end if;
   select count(*)::int into n from public.booking_oauth_authorization_states where state_hash=p_hash;return n;end $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_state(text,boolean) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_state(text,boolean) to novalure_app');
 await client.query(`create function public.synthetic_test_reconnect_state_reset(p_hash text) returns integer
   language plpgsql volatile security definer set search_path=pg_catalog,public as $fixture$
   declare n integer;begin update public.booking_oauth_authorization_states set consumed_at=null where state_hash=p_hash;
     get diagnostics n=row_count;return n;end $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_state_reset(text) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_state_reset(text) to novalure_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 const rights=(await client.query(`select has_table_privilege('crm_booking_reconnect_writer_owner','public.booking_oauth_authorization_states','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') table_access,
   has_column_privilege('crm_booking_reconnect_writer_owner','public.booking_oauth_authorization_states','state_hash','UPDATE') state_update,
   has_column_privilege('crm_booking_reconnect_writer_owner','public.booking_oauth_authorization_states','consumed_at','UPDATE') consume_update`)).rows[0];
 assert.deepEqual(rights,{table_access:false,state_update:false,consume_update:true});
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.booking_reconnect_state_hash',$3,true)",[fixture.workspace_id,fixture.user_id,state]);
 const call=async(hash,consume)=>(await client.query('select public.synthetic_test_reconnect_state($1,$2) n',[hash,consume])).rows[0].n;
 assert.equal(await call(state,false),1);assert.equal(await call(other,false),0);assert.equal(await call(other,true),0);
 await client.query('savepoint wrong_actor');await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);
 assert.equal(await call(state,false),0);assert.equal(await call(state,true),0);await client.query('rollback to savepoint wrong_actor');
 await client.query('savepoint wrong_workspace');await client.query("select set_config('app.tenant_id',$1,true)",[randomUUID()]);
 assert.equal(await call(state,false),0);assert.equal(await call(state,true),0);await client.query('rollback to savepoint wrong_workspace');
 assert.equal(await call(state,true),1);assert.equal(await call(state,true),0,'second consume is denied');
 assert.equal((await client.query('select public.synthetic_test_reconnect_state_reset($1) n',[state])).rows[0].n,0,'writer cannot reset consumed state');
 await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query("select to_regrole('crm_booking_reconnect_writer_owner') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic exact-state scope, first/second consume and writer reset denial; rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
