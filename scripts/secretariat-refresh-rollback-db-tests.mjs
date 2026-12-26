import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";

const require=createRequire(import.meta.url),{Client}=require("pg");
const ctl=require("@embedded-postgres/windows-x64").pg_ctl;
const dir=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO");
const command=args=>execFileSync(ctl,args,{stdio:"ignore",windowsHide:true});
const connect=async()=>{const c=new Client({host:"127.0.0.1",port:15439,user:"qa_admin",database:"neondb"});await c.connect();return c;};
const schema="qa_refresh_"+randomUUID().replaceAll("-","");
assert.match(schema,/^qa_refresh_[a-f0-9]{32}$/);
const stage=await readFile("migrations/staged/studio_secretariat_booking_refresh_attempts.sql","utf8");
const first=stage.indexOf("create table public.crm_secretariat_booking_refresh_attempts");
const last=stage.indexOf("alter table public.crm_secretariat_booking_refresh_attempts enable row level security");
assert.ok(first>0 && last>first);
let started=false,created=false,client;
try{
  command(["-D",dir,"-l",path.join(dir,"postgres.log"),"-o","-h 127.0.0.1 -p 15439","-w","start"]);started=true;
  client=await connect();
  await client.query("create schema "+schema);created=true;
  // Only test transaction durability and the real one-open-attempt constraint here.
  const table=schema+".crm_secretariat_booking_refresh_attempts";
  await client.query(stage.slice(first,last).replaceAll("public.crm_secretariat_booking_refresh_attempts",table));
  const attempt=randomUUID(),connection=randomUUID();
  await client.query("begin");
  await client.query(`insert into ${table}(id,workspace_id,organizer_id,connection_id,connection_revision,start_grant_id,start_principal_id,source_ciphertext_hash,lease_until)
    values($1,'8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101',$2,$3,1,$4,$5,repeat('a',64),clock_timestamp()+interval '60 seconds')`,
    [attempt,randomUUID(),connection,randomUUID(),randomUUID()]);
  await client.query("commit");
  await client.query("begin");
  await client.query(`update ${table} set phase='RESOLVED',finished_at=clock_timestamp() where id=$1`,[attempt]);
  await assert.rejects(client.query("select 1/0"),e=>e.code==="22012");
  await client.end();client=undefined;
  client=await connect();
  assert.deepEqual((await client.query(`select phase from ${table} where id=$1`,[attempt])).rows,[{phase:"PENDING"}]);
  await assert.rejects(client.query(`insert into ${table} select (jsonb_populate_record(null::${table},to_jsonb(a)||jsonb_build_object('id',$2::uuid))).*
    from ${table} a where id=$1`,[attempt,randomUUID()]),e=>e.code==="23505"&&e.constraint==="secretariat_refresh_one_open_per_connection");
  console.log("PASS: committed attempt survived failed save and reconnect; duplicate blocked by PostgreSQL.");
}finally{
  if(created){if(!client)client=await connect();await client.query("rollback");await client.query("drop schema "+schema+" cascade");}
  if(client)await client.end();
  if(started)command(["-D",dir,"-m","fast","-w","stop"]);
}
