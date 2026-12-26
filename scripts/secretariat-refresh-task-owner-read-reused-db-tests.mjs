import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster and transaction-only policy/test privileges.
// Neither GUCs nor these rows prove a personal cookie, task origin or UI.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const workspace='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101',project='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2';
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const fixture=(await client.query(`select u.id,g.original_contact_id,pg_get_userbyid(c.relowner) table_owner from public.workspace_users u
   join public.crm_secretariat_booking_pilot_grants g on g.workspace_id=u.workspace_id cross join pg_class c
   where c.oid='public.tasks'::regclass and u.workspace_id=$1 and u.status='active' and u.product_role='platform_admin' limit 1`,[workspace])).rows[0];
 assert.ok(fixture);assert.match(fixture.table_owner,/^[a-z][a-z0-9_]*$/);
 const good=randomUUID(),withContact=randomUUID(),withProject=randomUUID(),unrelated=randomUUID(),attemptId=randomUUID();
 await client.query('begin');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 await client.query(`insert into public.tasks(id,workspace_id,project_id,owner_user_id,title,contact_id,data_classification,data_purpose,metadata)
   values($1,$5,null,$6,'synthetic',null,'NOVALURE_INTERNAL','secretariat_booking_refresh_review',jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',$9::text))),
     ($2,$5,null,$6,'synthetic',$7,'NOVALURE_INTERNAL','secretariat_booking_refresh_review',jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',$9::text))),
     ($3,$5,$8,$6,'synthetic',null,'NOVALURE_INTERNAL','secretariat_booking_refresh_review',jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',$9::text))),
     ($4,$5,$8,$6,'synthetic',null,'NOVALURE_INTERNAL','crm_sales','{}'::jsonb)`,[good,withContact,withProject,unrelated,workspace,fixture.id,fixture.original_contact_id,project,attemptId]);
 await client.query('set session authorization neondb_owner');
 const writerSource=await readFile('migrations/staged/studio_secretariat_booking_refresh_task_rights.sql','utf8');
 const writerStop="raise exception 'BOOKING_REFRESH_TASK_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(writerSource.split(writerStop).length,2);await client.query(writerSource.replace(writerStop,'null;'));
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(`create function public.synthetic_test_refresh_writer_read(p_id uuid) returns integer language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select count(*)::int from public.tasks where id=p_id $fixture$`);
 await client.query('revoke all on function public.synthetic_test_refresh_writer_read(uuid) from public');
 await client.query('grant execute on function public.synthetic_test_refresh_writer_read(uuid) to novalure_app');
 await client.query('grant execute on function public.synthetic_test_refresh_writer_read(uuid) to novalure_secretariat_booking_executor');
 await client.query(`create function public.synthetic_test_refresh_writer_insert(p_id uuid,p_contact uuid) returns void language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ insert into public.tasks(id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose)
   values(p_id,current_setting('app.tenant_id')::uuid,current_setting('app.booking_refresh_owner_id')::uuid,null,p_contact,null,'Kalenderverbindung prüfen',
   jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id'))),
   'NOVALURE_INTERNAL','secretariat_booking_refresh_review') $fixture$`);
 await client.query('revoke all on function public.synthetic_test_refresh_writer_insert(uuid,uuid) from public');
 await client.query('grant execute on function public.synthetic_test_refresh_writer_insert(uuid,uuid) to novalure_app,novalure_secretariat_booking_executor');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 await client.query('reset session authorization');
 await client.query('set local role novalure_tenant_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[workspace,fixture.id]);
 const visible=async(id)=>(await client.query('select count(*)::int n from public.tasks where id=$1',[id])).rows[0].n;
 assert.equal(await visible(good),0);const existingBefore=await visible(unrelated);
 await client.query('reset role');await client.query(`set local role ${fixture.table_owner}`);
 const source=await readFile('migrations/staged/studio_secretariat_booking_refresh_task_owner_read.sql','utf8');
 const stop="raise exception 'BOOKING_REFRESH_OWNER_READ_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(source.split(stop).length,2);await client.query(source.replace(stop,'null;'));
 await client.query('reset role');await client.query('set local role novalure_tenant_app');
 assert.equal(await visible(good),1);assert.equal(await visible(withContact),0);assert.equal(await visible(withProject),0);
 assert.equal(await visible(unrelated),existingBefore,'unrelated task visibility must remain unchanged');
 await client.query('reset role');await client.query(`set local role ${fixture.table_owner}`);
 await client.query('create policy synthetic_wide_refresh_review on public.tasks for all to public using(true) with check(true)');
 await client.query('grant insert,delete on public.tasks to novalure_tenant_app');
 await client.query('reset role');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.booking_refresh_owner_id',$2,true),set_config('app.booking_refresh_attempt_id',$3,true)",[workspace,fixture.id,attemptId]);
 const writerVisible=async(id)=>{await client.query("select set_config('app.booking_refresh_review_task_id',$1,true)",[id]);return (await client.query('select public.synthetic_test_refresh_writer_read($1) n',[id])).rows[0].n;};
 assert.equal(await writerVisible(good),1);assert.equal(await writerVisible(withContact),0);assert.equal(await writerVisible(withProject),0);
 const tryInsert=async(id,contact=null)=>{await client.query("select set_config('app.booking_refresh_review_task_id',$1,true)",[id]);await client.query('select public.synthetic_test_refresh_writer_insert($1,$2)',[id,contact]);};
 await client.query('savepoint app_insert');await assert.rejects(tryInsert(randomUUID()),e=>e.code==='42501');await client.query('rollback to savepoint app_insert');
 await client.query('reset session authorization');
 await client.query('set session authorization novalure_secretariat_booking_executor');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('app.booking_refresh_owner_id',$3,true),set_config('app.booking_refresh_attempt_id',$4,true)",[workspace,randomUUID(),fixture.id,attemptId]);
 assert.equal(await writerVisible(good),1);assert.equal(await writerVisible(withContact),0);assert.equal(await writerVisible(withProject),0);
 await client.query('savepoint executor_bad_contact');await assert.rejects(tryInsert(randomUUID(),fixture.original_contact_id),e=>e.code==='42501');await client.query('rollback to savepoint executor_bad_contact');
 const inserted=randomUUID();await tryInsert(inserted);assert.equal(await writerVisible(inserted),1);
 await client.query('reset session authorization');
 await client.query('reset role');await client.query('set local role novalure_tenant_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[workspace,fixture.id]);
 assert.equal(await visible(good),1);assert.equal(await visible(withContact),0);assert.equal(await visible(withProject),0);
 assert.equal((await client.query("update public.tasks set title='synthetic changed' where id=$1",[good])).rowCount,0);
 assert.equal((await client.query('delete from public.tasks where id=$1',[good])).rowCount,0);
 await client.query('savepoint deny_insert');await assert.rejects(client.query(`insert into public.tasks(id,workspace_id,owner_user_id,title,data_classification,data_purpose)
   values($1,$2,$3,'synthetic','NOVALURE_INTERNAL','secretariat_booking_refresh_review')`,[randomUUID(),workspace,fixture.id]));
 await client.query('rollback to savepoint deny_insert');
 await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);assert.equal(await visible(good),0);
 await client.query("select set_config('app.actor_id',$1,true),set_config('app.tenant_id',$2,true)",[fixture.id,randomUUID()]);assert.equal(await visible(good),0);
 await client.query('rollback');
 assert.equal((await client.query("select count(*)::int n from pg_policy where polrelid='public.tasks'::regclass and polname='booking_refresh_owner_read'")).rows[0].n,0);
 console.log('PASS: synthetic refresh task owner RLS, restrictive PUBLIC-OR fences and rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
