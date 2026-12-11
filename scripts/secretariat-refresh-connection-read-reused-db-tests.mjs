import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only; no real OAuth, provider, credentials or
// persistent writes. GUC-scoped RLS is not host authentication or a writer.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const fixture=(await client.query(`select workspace_id,user_id,id,revision from public.booking_calendar_connections
   where workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and provider='microsoft' limit 1`)).rows[0];assert.ok(fixture);
 const oldRevision=Number(fixture.revision);assert.ok(Number.isSafeInteger(oldRevision)&&oldRevision>0);
 await client.query('begin');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');
 const stage=await readFile('migrations/staged/studio_secretariat_booking_reconnect_connection_rights.sql','utf8');
 for(const tamper of [
   'create policy synthetic_public_connection on public.booking_calendar_connections for select to public using(true)',
   'grant select(created_at) on public.booking_calendar_connections to crm_booking_reconnect_writer_owner',
   'grant update(provider) on public.booking_calendar_connections to crm_booking_reconnect_writer_owner',
 ]) {
   await client.query('savepoint connection_tamper');await client.query(tamper);
   await assert.rejects(client.query(stage),e=>e.code==='42501'&&e.message==='BOOKING_RECONNECT_CONNECTION_PROFILE_DENIED');
   await client.query('rollback to savepoint connection_tamper');
 }
 await client.query(stage);
 const refreshStage=(await readFile('migrations/staged/studio_secretariat_booking_refresh_connection_read.sql','utf8')).replace(" raise exception 'BOOKING_REFRESH_CONNECTION_NOT_QUALIFIED' using errcode='42501';",'');
 await client.query(refreshStage);
 await client.query('create policy synthetic_public_refresh on public.booking_calendar_connections for all to public using(true) with check(true)');
 const rights=(await client.query(`select has_table_privilege('crm_booking_reconnect_writer_owner','public.booking_calendar_connections','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') table_access,
   has_column_privilege('crm_booking_reconnect_writer_owner','public.booking_calendar_connections','provider','UPDATE') provider_update,
   has_column_privilege('crm_booking_reconnect_writer_owner','public.booking_calendar_connections','revision','UPDATE') revision_update`)).rows[0];
 assert.deepEqual(rights,{table_access:false,provider_update:false,revision_update:true});
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(`create function public.synthetic_test_reconnect_connection(p_id uuid,p_write boolean,p_revision bigint,p_account text) returns integer
   language plpgsql volatile security definer set search_path=pg_catalog,public as $fixture$
   declare n integer;begin if p_write then update public.booking_calendar_connections set status='connected',account_id=p_account,revision=p_revision where id=p_id;
     get diagnostics n=row_count;return n;end if;
   select count(*)::int into n from public.booking_calendar_connections where id=p_id;return n;end $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_connection(uuid,boolean,bigint,text) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_connection(uuid,boolean,bigint,text) to novalure_app,novalure_secretariat_booking_executor');
 await client.query(`create function public.synthetic_test_reconnect_connection_forbidden() returns void
   language sql volatile security definer set search_path=pg_catalog,public as $fixture$
   update public.booking_calendar_connections set provider=provider where false $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_connection_forbidden() from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_connection_forbidden() to novalure_app');
 await client.query(`create function public.synthetic_test_refresh_connection_lock(p_id uuid) returns boolean
   language plpgsql volatile security definer set search_path=pg_catalog,public as $fixture$
   begin perform id from public.booking_calendar_connections where id=p_id for share;return found;end $fixture$`);
 await client.query('revoke all on function public.synthetic_test_refresh_connection_lock(uuid) from public');
 await client.query('grant execute on function public.synthetic_test_refresh_connection_lock(uuid) to novalure_app,novalure_secretariat_booking_executor');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 const syntheticAccount='synthetic-account';
 await client.query(`select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.booking_reconnect_connection_id',$3,true),
   set_config('app.booking_reconnect_expected_revision',$4,true),set_config('app.booking_reconnect_new_revision',$5,true),set_config('app.booking_reconnect_account_id',$6,true)`,
   [fixture.workspace_id,fixture.user_id,fixture.id,String(oldRevision),String(oldRevision+1),syntheticAccount]);
 const call=async(id=fixture.id,write=false,revision=oldRevision+1,account=syntheticAccount)=>(await client.query('select public.synthetic_test_reconnect_connection($1,$2,$3,$4) n',[id,write,revision,account])).rows[0].n;
 assert.equal(await call(),1);assert.equal((await client.query('select public.synthetic_test_refresh_connection_lock($1) ok',[fixture.id])).rows[0].ok,true);assert.equal(await call(randomUUID()),0);
 await client.query('savepoint wrong_actor');await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);assert.equal(await call(),0);assert.equal(await call(fixture.id,true),0);await client.query('rollback to savepoint wrong_actor');
 await client.query('savepoint wrong_workspace');await client.query("select set_config('app.tenant_id',$1,true)",[randomUUID()]);assert.equal(await call(),0);assert.equal(await call(fixture.id,true),0);await client.query('rollback to savepoint wrong_workspace');
 await client.query('savepoint wrong_revision');await client.query("select set_config('app.booking_reconnect_expected_revision',$1,true)",[String(oldRevision+9)]);assert.equal(await call(fixture.id,true),0);await client.query('rollback to savepoint wrong_revision');
 for(const [revision,account] of [[oldRevision+2,syntheticAccount],[oldRevision+1,'different-synthetic-account']]) {
   await client.query('savepoint wrong_write');await assert.rejects(call(fixture.id,true,revision,account),e=>e.code==='42501');await client.query('rollback to savepoint wrong_write');
 }
 await client.query('savepoint forbidden_column');await assert.rejects(client.query('select public.synthetic_test_reconnect_connection_forbidden()'),e=>e.code==='42501');await client.query('rollback to savepoint forbidden_column');
 assert.equal(await call(fixture.id,true),1);assert.equal(await call(fixture.id,true),0,'old revision cannot write twice');
 await client.query('reset session authorization');
 await client.query('set session authorization novalure_secretariat_booking_executor');
 await client.query(`select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.booking_refresh_owner_id',$3,true),set_config('app.booking_refresh_connection_id',$4,true)`,[fixture.workspace_id,randomUUID(),fixture.user_id,fixture.id]);
 assert.equal(await call(),1,'executor sees matching connection despite different service actor');
 assert.equal((await client.query('select public.synthetic_test_refresh_connection_lock($1) ok',[fixture.id])).rows[0].ok,true);
 await client.query('savepoint refresh_wrong_owner');await client.query("select set_config('app.booking_refresh_owner_id',$1,true)",[randomUUID()]);assert.equal(await call(),0);await client.query('rollback to savepoint refresh_wrong_owner');
 await client.query('savepoint refresh_wrong_connection');await client.query("select set_config('app.booking_refresh_connection_id',$1,true)",[randomUUID()]);assert.equal(await call(),0);await client.query('rollback to savepoint refresh_wrong_connection');
 await client.query('savepoint executor_write');await assert.rejects(call(fixture.id,true),e=>e.code==='42501');await client.query('rollback to savepoint executor_write');
 await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query("select to_regrole('crm_booking_reconnect_writer_owner') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic refresh/reconnect RLS with broad PUBLIC policy, foreign scope and executor write deny; rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
