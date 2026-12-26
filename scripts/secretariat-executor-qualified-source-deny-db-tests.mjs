import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {randomUUID} from "node:crypto";
import path from "node:path";

// Existing synthetic fixture only; all SQL is rolled back. If the Organizer
// helper is absent, a test-only always-false function is used. It cannot
// establish positive authority or a real Executor/host/provider integration.
const require=createRequire(import.meta.url),{Client}=require("pg"),pgCtl=require("@embedded-postgres/windows-x64").pg_ctl;
const dir=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO"),port=15439;
const run=args=>execFileSync(pgCtl,args,{stdio:"ignore",windowsHide:true});
const adapter="public.crm_secretariat_executor_qualified_source(uuid,uuid,uuid,text,text,uuid,bigint)";
const helper="public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)";
let started=false,client;
try {
  run(["-D",dir,"-l",path.join(dir,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-t","15","-w","start"]);started=true;
  client=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await client.connect();
  await client.query("begin");
  for(const fn of [adapter,helper])assert.equal((await client.query("select to_regprocedure($1) is null missing",[fn])).rows[0].missing,true);
  assert.equal((await client.query("select to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is not null present")).rows[0].present,true);
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await readFile("migrations/staged/studio_secretariat_qualified_source.sql","utf8"));
  if(!(await client.query("select to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is not null present")).rows[0].present){
    await client.query("create function public.crm_secretariat_booking_executor_organizer(uuid,uuid,text) returns boolean language sql as 'select false'");
    await client.query("revoke all on function public.crm_secretariat_booking_executor_organizer(uuid,uuid,text) from public");
  }
  await client.query(await readFile("migrations/staged/studio_secretariat_executor_qualified_source.sql","utf8"));
  for(const fn of [adapter,helper])for(const role of ["novalure_app","novalure_tenant_app","novalure_secretariat_booking_executor"])
    assert.equal((await client.query("select has_function_privilege($1,$2::regprocedure,'execute') allowed",[role,fn])).rows[0].allowed,false);
  await client.query(`create function public.synthetic_executor_qualified_deny(uuid,uuid,uuid,text,text,uuid,bigint) returns boolean
    language sql volatile security definer set search_path=pg_catalog,public as
    'select public.crm_secretariat_executor_qualified_source($1,$2,$3,$4,$5,$6,$7)'`);
  await client.query("revoke all on function public.synthetic_executor_qualified_deny(uuid,uuid,uuid,text,text,uuid,bigint) from public");
  await client.query("grant execute on function public.synthetic_executor_qualified_deny(uuid,uuid,uuid,text,text,uuid,bigint) to novalure_secretariat_booking_executor");
  await client.query("reset role");await client.query("revoke create on schema public from crm_website_sales_metadata_owner");
  await client.query("revoke crm_website_sales_metadata_owner from neondb_owner granted by current_user");await client.query("reset session authorization");
  await client.query("set session authorization novalure_secretariat_booking_executor");
  const args=[randomUUID(),randomUUID(),randomUUID(),"a".repeat(64),"{}",randomUUID(),Math.floor(Date.now()/1000)+60];
  await client.query("savepoint direct_denied");
  await assert.rejects(client.query("select public.crm_secretariat_executor_qualified_source($1,$2,$3,$4,$5,$6,$7)",args),e=>e.code==="42501");
  await client.query("rollback to savepoint direct_denied");
  assert.equal((await client.query("select public.synthetic_executor_qualified_deny($1,$2,$3,$4,$5,$6,$7) ok",args)).rows[0].ok,false);
  await client.query("reset session authorization");await client.query("rollback");
  assert.equal((await client.query("select to_regprocedure($1) is null missing",[adapter])).rows[0].missing,true);
  console.log("PASS: staged adapter/helper deny direct EXECUTE, invalid synthetic request denied, rollback complete; no positive authority proof");
} finally {
  if(client){try{await client.query("rollback");}catch{}await client.end().catch(()=>{});}
  if(started)run(["-D",dir,"-m","fast","-t","15","-w","stop"]);
}
