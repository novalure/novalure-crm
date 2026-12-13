import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster; no production rights, provider calls or
// permanent rows. Counts test RLS visibility, not actor authentication or
// the future writer's advisory-lock discipline.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const fixture=(await client.query(`select workspace_id,user_id,id from public.booking_calendar_connections
   where workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid limit 1`)).rows[0];assert.ok(fixture,'synthetic connection required');
 const countActive=`count(*) filter(where state in ('processing','uncertain') or (state='held' and expires_at>clock_timestamp())
   or (blocked_ends_at>clock_timestamp() and (state='confirmed' or (state='conflict' and provider_event_id is not null))))::int active`;
 const baseline=(await client.query(`select count(*)::int total,${countActive} from public.booking_reservations
   where workspace_id=$1 and organizer_id=$2 and connection_id=$3`,[fixture.workspace_id,fixture.user_id,fixture.id])).rows[0];
 await client.query('begin');
 for(const [state,live,event] of [['held',true,null],['processing',true,null],['uncertain',true,null],
   ['confirmed',true,null],['conflict',true,'synthetic-event'],['held',false,null],['conflict',false,null]]) {
   await client.query(`insert into public.booking_reservations(id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,
     starts_at,ends_at,blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key,provider_event_id)
     values($1,$2,$3,'microsoft','teams',$4,1,'synthetic-calendar','synthetic',statement_timestamp()+interval '1 hour',
       statement_timestamp()+interval '2 hours',statement_timestamp()+interval '1 hour',statement_timestamp()+interval '2 hours',$5,
       statement_timestamp()+($6::int*interval '1 minute'),'{}'::jsonb,'synthetic-hash',$7,$8)`,
     [randomUUID(),fixture.workspace_id,fixture.user_id,fixture.id,state,live?10:-10,randomUUID(),event]);
 }
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');
 await client.query(await readFile('migrations/staged/studio_secretariat_booking_reconnect_reservation_read.sql','utf8'));
 const rights=(await client.query(`select has_table_privilege('crm_booking_reconnect_writer_owner','public.booking_reservations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') table_access,
   has_any_column_privilege('crm_booking_reconnect_writer_owner','public.booking_reservations','INSERT,UPDATE,REFERENCES') column_write`)).rows[0];
 assert.deepEqual(rights,{table_access:false,column_write:false});
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(`create function public.synthetic_test_reconnect_reservations(p_connection uuid) returns jsonb language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select jsonb_build_object('total',count(*)::int,'active',${countActive.replace(' active','')}) from public.booking_reservations where connection_id=p_connection $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_reservations(uuid) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_reservations(uuid) to novalure_app');
 await client.query(`create function public.synthetic_test_reconnect_reservation_write() returns void language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ update public.booking_reservations set state=state where false $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_reservation_write() from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_reservation_write() to novalure_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[fixture.workspace_id,fixture.user_id]);
 const read=async()=>(await client.query('select public.synthetic_test_reconnect_reservations($1) value',[fixture.id])).rows[0].value;
 assert.deepEqual(await read(),{total:baseline.total+7,active:baseline.active+5},'all active synthetic reservation states must be visible');
 await client.query('savepoint no_write');await assert.rejects(client.query('select public.synthetic_test_reconnect_reservation_write()'),e=>e.code==='42501');await client.query('rollback to savepoint no_write');
 await client.query('savepoint wrong_actor');await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);assert.deepEqual(await read(),{total:0,active:0});await client.query('rollback to savepoint wrong_actor');
 await client.query('savepoint wrong_workspace');await client.query("select set_config('app.tenant_id',$1,true)",[randomUUID()]);assert.deepEqual(await read(),{total:0,active:0});await client.query('rollback to savepoint wrong_workspace');
 await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query("select to_regrole('crm_booking_reconnect_writer_owner') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic complete actor-scoped reservation visibility, foreign scope and write denial; rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
