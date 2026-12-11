import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";

// Existing synthetic fixture; transaction is rolled back, including policy.
const require=createRequire(import.meta.url),{Client}=require("pg"),pgCtl=require("@embedded-postgres/windows-x64").pg_ctl;
const directory=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO"),port=15439;
const run=args=>execFileSync(pgCtl,args,{stdio:"ignore",windowsHide:true});
const workspace="8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101",project="f7d83c6b-d08d-4d73-b822-1f1c0b4733d2";
let started=false,client;
try {
  run(["-D",directory,"-l",path.join(directory,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-t","15","-w","start"]);started=true;
  client=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await client.connect();
  const found=await client.query(`select u.id,g.original_contact_id,pg_get_userbyid(c.relowner) as table_owner
    from public.workspace_users u join public.crm_secretariat_booking_pilot_grants g on g.workspace_id=u.workspace_id
    cross join pg_class c where c.oid='public.tasks'::regclass and u.workspace_id=$1 and u.status='active'
    and (u.role in('owner','admin') or u.product_role in('platform_admin','novalureGrowth','novalureAdmin','novalure_sales',
    'novalure_onboarding','novalure_customer_success','novalure_operator','customer_owner','workspace_admin')) limit 1`,[workspace]);
  assert.equal(found.rowCount,1,"synthetic authorized task owner required");const base=found.rows[0];
  assert.match(base.table_owner,/^[a-z][a-z0-9_]*$/);
  const task=randomUUID(),withContact=randomUUID(),wrongPurpose=randomUUID();
  await client.query("begin");
  await client.query(`insert into public.tasks(id,workspace_id,project_id,owner_user_id,title,contact_id,data_classification,data_purpose)
    values($1,$4,$5,$6,'Interne Sessionprüfung',null,'NOVALURE_INTERNAL','secretariat_session_review'),
    ($2,$4,$5,$6,'Interne Sessionprüfung',$7,'NOVALURE_INTERNAL','secretariat_session_review'),
    ($3,$4,$5,$6,'Interne Sessionprüfung',null,'NOVALURE_INTERNAL','unrelated_synthetic')`,
    [task,withContact,wrongPurpose,workspace,project,base.id,base.original_contact_id]);
  await client.query("set local role novalure_tenant_app");
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[workspace,base.id]);
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[task])).rows[0].n,0);
  await client.query("reset role");await client.query(`set local role ${base.table_owner}`);
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_owner_read.sql","utf8"));
  await client.query("reset role");await client.query("set local role novalure_tenant_app");
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[task])).rows[0].n,1);
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=any($1::uuid[])",[[withContact,wrongPurpose]])).rows[0].n,0);
  assert.equal((await client.query("update public.tasks set title='synthetic change' where id=$1",[task])).rowCount,0);
  // Simulate an additional broad permissive policy: the purpose-specific
  // restrictive fences must still deny access and all tenant writes.
  await client.query("reset role");await client.query(`set local role ${base.table_owner}`);
  await client.query("create policy synthetic_wide_review on public.tasks for all to novalure_tenant_app using(true) with check(true)");
  await client.query("grant insert,delete on public.tasks to novalure_tenant_app");
  await client.query("reset role");await client.query("set local role novalure_tenant_app");
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[task])).rows[0].n,1);
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[withContact])).rows[0].n,0);
  assert.equal((await client.query("update public.tasks set title='synthetic change' where id=$1",[task])).rowCount,0);
  assert.equal((await client.query("delete from public.tasks where id=$1",[task])).rowCount,0);
  await client.query("savepoint deny_insert");
  await assert.rejects(client.query(`insert into public.tasks(id,workspace_id,project_id,owner_user_id,title,data_classification,data_purpose)
    values($1,$2,$3,$4,'synthetic','NOVALURE_INTERNAL','secretariat_session_review')`,[randomUUID(),workspace,project,base.id]));
  await client.query("rollback to savepoint deny_insert");await client.query("release savepoint deny_insert");
  await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[task])).rows[0].n,0);
  await client.query("select set_config('app.actor_id',$1,true),set_config('app.tenant_id',$2,true)",[base.id,randomUUID()]);
  assert.equal((await client.query("select count(*)::int n from public.tasks where id=$1",[task])).rows[0].n,0);
  await client.query("rollback");
  assert.equal((await client.query("select count(*)::int n from pg_policies where schemaname='public' and tablename='tasks' and policyname='secretariat_session_review_owner_read'")).rows[0].n,0);
  console.log("Synthetic owner read and restrictive fences against broad OR policies, wrong actor/tenant/contact, write denial and rollback: passed");
} finally {
  if(client){try{await client.query("rollback");}catch{}await client.end().catch(()=>{});}
  if(started)run(["-D",directory,"-m","fast","-t","15","-w","stop"]);
}
