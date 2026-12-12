import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {randomUUID} from "node:crypto";
import path from "node:path";

// Existing synthetic fixture only. All DDL/data are rolled back. The staged
// installer is first tested unchanged. A synthetic claim binding exercises the
// reservation INSERT under the application role. A separate legacy booking
// with an already queued job exercises the worker guard.
const require=createRequire(import.meta.url),{Client}=require("pg"),pgCtl=require("@embedded-postgres/windows-x64").pg_ctl;
const dir=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO"),port=15439;
const run=args=>execFileSync(pgCtl,args,{stdio:"ignore",windowsHide:true});
let started=false,client;
try {
  run(["-D",dir,"-l",path.join(dir,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-t","15","-w","start"]);started=true;
  client=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await client.connect();
  const stage=await readFile("migrations/staged/studio_secretariat_booking_message_policy.sql","utf8");
  await client.query("begin");
  await assert.rejects(client.query(stage),e=>e.code==="42501" && e.message==="SECRETARIAT_MESSAGE_POLICY_NOT_QUALIFIED");
  await client.query("rollback");
  await client.query("begin");
  const grant=(await client.query(`select g.id,g.workspace_id,g.organizer_id,g.connection_id,g.calendar_id,g.connection_revision
    from public.crm_secretariat_booking_pilot_grants g
    join public.workspace_users u on u.id=g.organizer_id and u.workspace_id=g.workspace_id and u.status='active'
    join public.workspace_module_settings m on m.workspace_id=g.workspace_id and m.module_key='calendar' and m.enabled
    join public.booking_calendar_connections c on c.id=g.connection_id and c.workspace_id=g.workspace_id and c.user_id=g.organizer_id
    limit 1`)).rows[0];
  assert.ok(grant,"Synthetic active organizer fixture required");
  const cutoff=stage.indexOf("end $guard$;")+"end $guard$;".length,marker=stage.indexOf("create function public.secretariat_message_binding_inactive()");
  assert.ok(cutoff>"end $guard$;".length&&marker>cutoff);
  await client.query(stage.slice(cutoff,marker));
  await client.query('set session authorization neondb_owner');
  await client.query('grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user');
  await client.query('grant create on schema public to crm_website_sales_metadata_owner');
  await client.query('set local role crm_website_sales_metadata_owner');
  await client.query(await readFile('migrations/staged/studio_secretariat_booking_hold_message_binding.sql','utf8'));
  await client.query('reset role');await client.query('reset session authorization');
  await client.query('savepoint test_new_hold');
  await client.query(stage.slice(marker));
  const coreKey=randomUUID(),email='fixture@example.invalid';
  await client.query(`insert into crm_secretariat_hold_message_bindings
    select $1,$2,$3,$4,$5,$6,$7,'Synthetic test',now()+interval '2 days',now()+interval '2 days 30 minutes',
    encode(public.digest(convert_to($8,'UTF8'),'sha256'),'hex'),now()+interval '5 minutes'`,
    [coreKey,grant.id,grant.workspace_id,grant.organizer_id,grant.connection_id,grant.connection_revision,grant.calendar_id,email]);
  await client.query('set session authorization novalure_app');
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[grant.workspace_id,grant.organizer_id]);
  const insertHold=(key,address)=>client.query(`insert into booking_reservations
    (id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,starts_at,ends_at,
     blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key,recipient_email)
    values(gen_random_uuid(),$1,$2,'microsoft','teams',$3,$4,$5,'Synthetic test',now()+interval '2 days',now()+interval '2 days 30 minutes',
      now()+interval '2 days',now()+interval '2 days 30 minutes','held',now()+interval '5 minutes','{}','fixture',$6,$7)
    returning secretariat_message_policy policy`,[grant.workspace_id,grant.organizer_id,grant.connection_id,grant.connection_revision,grant.calendar_id,key,address]);
  await client.query('savepoint mismatch');
  await assert.rejects(insertHold(coreKey,'wrong@example.invalid'),e=>e.code==='42501'&&e.message==='SECRETARIAT_MESSAGE_BINDING_MISMATCH');
  await client.query('rollback to savepoint mismatch');
  assert.equal((await insertHold(coreKey,email)).rows[0].policy,'outlook_only');
  assert.equal((await insertHold(randomUUID(),email)).rows[0].policy,'ordinary');
  await client.query('reset session authorization');
  await client.query('rollback to savepoint test_new_hold');
  const restricted=randomUUID(),ordinary=randomUUID(),restrictedJob=randomUUID(),ordinaryJob=randomUUID();
  for(const booking of [restricted,ordinary])await client.query(`insert into public.booking_reservations
    (id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,starts_at,ends_at,
     blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key,recipient_email)
    values($1,$2,$3,'microsoft','teams',$4,$5,$6,'Synthetic test',now()+interval '1 day',now()+interval '1 day 30 minutes',
      now()+interval '1 day',now()+interval '1 day 30 minutes','confirmed',now()+interval '5 minutes','{}'::jsonb,'synthetic',$7,'synthetic@example.invalid')`,
    [booking,grant.workspace_id,grant.organizer_id,grant.connection_id,grant.connection_revision,grant.calendar_id,randomUUID()]);
  for(const [id,booking] of [[restrictedJob,restricted],[ordinaryJob,ordinary]])await client.query(`insert into public.booking_message_jobs
    (id,workspace_id,organizer_id,booking_id,booking_version,kind,template_kind,language,scheduled_for,recipient_email,template)
    values($1,$2,$3,$4,1,'confirmation','confirmation','en',now(),'synthetic@example.invalid','{}'::jsonb)`,
    [id,grant.workspace_id,grant.organizer_id,booking]);
  await client.query(`update public.booking_reservations set secretariat_message_policy='outlook_only',
    secretariat_message_grant_id=$2,secretariat_message_recipient_digest=$3 where id=$1`,[restricted,grant.id,"a".repeat(64)]);
  await client.query(stage.slice(marker));

  await client.query("set session authorization novalure_app");
  await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[grant.workspace_id,grant.organizer_id]);
  const roles=(await client.query(`select not rolsuper and not rolbypassrls and not rolcreatedb and not rolcreaterole
      and pg_has_role(current_user,'novalure_tenant_app','USAGE') as safe
    from pg_roles where rolname=current_user`)).rows[0];assert.equal(roles?.safe,true);
  const rows=(await client.query(`select id,to_jsonb(booking_reservations)->>'secretariat_message_policy' as policy
    from public.booking_reservations where id=any($1::uuid[])`,[[ordinary,restricted]])).rows;
  assert.equal(rows.find(r=>r.id===ordinary)?.policy,"ordinary");assert.equal(rows.find(r=>r.id===restricted)?.policy,"outlook_only");
  async function denied(sql,params,message) {await client.query("savepoint expected_denial");await assert.rejects(client.query(sql,params),e=>e.code==="42501"&&e.message===message);await client.query("rollback to savepoint expected_denial");}
  await denied("update public.booking_message_jobs set status='sending' where id=$1",[restrictedJob],"SECRETARIAT_MESSAGE_JOB_DENIED");
  await denied("update public.booking_reservations set recipient_email='other@example.invalid' where id=$1",[restricted],"SECRETARIAT_MESSAGE_BINDING_IMMUTABLE");
  await denied(`insert into public.booking_message_jobs(workspace_id,organizer_id,booking_id,booking_version,kind,template_kind,language,scheduled_for,recipient_email,template)
    values($1,$2,$3,2,'confirmation','confirmation','en',now(),'synthetic@example.invalid','{}'::jsonb)`,[grant.workspace_id,grant.organizer_id,restricted],"SECRETARIAT_MESSAGE_JOB_DENIED");
  await denied("update public.booking_reservations set secretariat_message_policy='ordinary',secretariat_message_grant_id=null,secretariat_message_recipient_digest=null where id=$1",[restricted],"SECRETARIAT_MESSAGE_BINDING_UNAVAILABLE");
  assert.equal((await client.query(`insert into public.booking_message_jobs(workspace_id,organizer_id,booking_id,booking_version,kind,template_kind,language,scheduled_for,recipient_email,template)
    values($1,$2,$3,2,'confirmation','confirmation','en',now(),'synthetic@example.invalid','{}'::jsonb) returning id`,[grant.workspace_id,grant.organizer_id,ordinary])).rowCount,1);
  assert.equal((await client.query("update public.booking_reservations set secretariat_message_policy='ordinary',secretariat_message_grant_id=null,secretariat_message_recipient_digest=null where id=$1 returning id",[ordinary])).rowCount,1);
  assert.equal((await client.query("update public.booking_message_jobs set status='sending' where id=$1 returning id",[ordinaryJob])).rowCount,1);
  await client.query("rollback");
  console.log("PASS: staged installer denies; isolated role blocks restricted old-worker claim/insert and binding mutation; ordinary claim works; rollback complete");
} finally {
  if(client){try{await client.query("rollback");}catch{}await client.end().catch(()=>{});}
  if(started)run(["-D",dir,"-m","fast","-t","15","-w","stop"]);
}
