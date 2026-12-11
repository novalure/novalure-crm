import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

// Reuse the named local synthetic fixture only; all objects, temporary
// membership, test records and rights are rolled back. No live database.
const require=createRequire(import.meta.url),{Client}=require("pg"),pgCtl=require("@embedded-postgres/windows-x64").pg_ctl;
const directory=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO"),port=15439;
const command=args=>execFileSync(pgCtl,args,{stdio:"ignore",windowsHide:true});
const key=()=>generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"}).toString("base64url");
let started=false,client;
try {
  command(["-D",directory,"-l",path.join(directory,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-t","15","-w","start"]);started=true;
  client=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await client.connect();
  const found=await client.query(`select g.id,g.principal_id,g.delegation_public_key,d.decision_hash
    from public.crm_secretariat_booking_pilot_grants g join public.crm_secretariat_booking_owner_decisions d
    on d.grant_id=g.id and d.decision_id=g.decision_id limit 1`);
  assert.equal(found.rowCount,1,"synthetic predecessor required");const base=found.rows[0];
  assert.equal((await client.query("select to_regclass('public.crm_secretariat_session_review_grants') is null as absent")).rows[0].absent,true);
  await client.query("begin");
  assert.equal((await client.query("select to_regrole('qa_secretariat_review_acl_probe') is null as absent")).rows[0].absent,true);
  await client.query("create role qa_secretariat_review_acl_probe nologin");
  await client.query("set session authorization neondb_owner");
  await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
  await client.query("grant create on schema public to crm_website_sales_metadata_owner");
  await client.query("set local role crm_website_sales_metadata_owner");
  await client.query(await readFile("migrations/staged/studio_secretariat_booking_session_status.sql","utf8"));
  const registry=await readFile("migrations/staged/studio_secretariat_session_review_registry.sql","utf8");
  await client.query("savepoint default_acl_probe");
  await client.query("alter default privileges grant select on tables to qa_secretariat_review_acl_probe");
  await assert.rejects(client.query(registry),/SECRETARIAT_REVIEW_ACL_UNSAFE/);
  await client.query("rollback to savepoint default_acl_probe");
  await client.query("release savepoint default_acl_probe");
  await client.query("savepoint membership_probe");
  await client.query("reset role");
  await client.query("grant crm_website_sales_metadata_owner to qa_secretariat_review_acl_probe with admin false,inherit true,set false granted by current_user");
  await client.query("set local role crm_website_sales_metadata_owner");
  await assert.rejects(client.query(registry),/SECRETARIAT_REVIEW_ACL_UNSAFE/);
  await client.query("rollback to savepoint membership_probe");
  await client.query("release savepoint membership_probe");
  for(const builtin of ["pg_read_all_data","pg_write_all_data"]) {
    await client.query("savepoint builtin_membership_probe");
    await client.query("reset role");await client.query("reset session authorization");
    await client.query(`grant ${builtin} to qa_secretariat_review_acl_probe with admin false,inherit false,set true`);
    await client.query("set session authorization neondb_owner");await client.query("set local role crm_website_sales_metadata_owner");
    await assert.rejects(client.query(registry),/SECRETARIAT_REVIEW_ACL_UNSAFE/);
    await client.query("rollback to savepoint builtin_membership_probe");
    await client.query("release savepoint builtin_membership_probe");
  }
  await client.query(registry);
  await client.query(await readFile("migrations/staged/studio_secretariat_session_review_owner_scope.sql","utf8"));
  const scope=await client.query(`select public.crm_secretariat_session_review_owner_scope(null,null,null,null,null,null,null,null) as allowed,
    case when to_regrole('novalure_secretariat_booking_executor') is null then true else
    not has_function_privilege('novalure_secretariat_booking_executor',
      'public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)','EXECUTE') end as executor_denied`);
  assert.deepEqual(scope.rows[0],{allowed:false,executor_denied:true});
  const scopeAcl=await readFile("migrations/staged/studio_secretariat_session_review_owner_scope_acl.sql","utf8");
  const gateStage=await readFile("migrations/staged/studio_secretariat_session_review_owner_gate.sql","utf8");
  await client.query("savepoint scope_membership_probe");
  await client.query("reset role");
  await client.query("grant crm_website_sales_metadata_owner to qa_secretariat_review_acl_probe with admin false,inherit false,set true granted by current_user");
  await client.query("set local role crm_website_sales_metadata_owner");
  await assert.rejects(client.query(scopeAcl),/SECRETARIAT_REVIEW_SCOPE_ACL_DENIED/);
  await client.query("rollback to savepoint scope_membership_probe");await client.query("release savepoint scope_membership_probe");
  await client.query(scopeAcl);
  await client.query("reset role");
  await client.query("savepoint gate_membership_probe");
  await client.query("grant crm_website_sales_metadata_owner to qa_secretariat_review_acl_probe with admin false,inherit false,set true granted by current_user");
  await assert.rejects(client.query(gateStage),/SECRETARIAT_REVIEW_OWNER_GATE_INSTALLER_REQUIRED/);
  await client.query("rollback to savepoint gate_membership_probe");await client.query("release savepoint gate_membership_probe");
  await client.query(gateStage);
  const gate=await client.query(`select public.crm_secretariat_session_review_owner_gate(null,null,null,null,null,null,null,null) as allowed,
    case when to_regrole('novalure_secretariat_booking_executor') is null then true else
    not has_function_privilege('novalure_secretariat_booking_executor',
      'public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)','EXECUTE') end as executor_denied`);
  assert.deepEqual(gate.rows[0],{allowed:false,executor_denied:true});
  await client.query("set local role crm_website_sales_metadata_owner");
  const grant=randomUUID(),session=randomUUID(),operation=randomUUID(),reviewKey=key(),nonce=randomUUID();
  await client.query("insert into public.crm_secretariat_booking_session_issuances(grant_id,operation_id,session_id,token_hash) values($1,$2,$3,$4)",
    [base.id,operation,session,"a".repeat(64)]);
  const insert=`insert into public.crm_secretariat_session_review_grants
    (id,booking_grant_id,principal_id,decision_hash,session_id,operation_id,review_public_key,not_before,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes')`;
  const args=[grant,base.id,base.principal_id,base.decision_hash,session,operation,reviewKey];
  async function denied(sql,params){await client.query("savepoint expected_denial");try{await assert.rejects(client.query(sql,params));}
    finally{await client.query("rollback to savepoint expected_denial");await client.query("release savepoint expected_denial");}}
  await denied(insert,[randomUUID(),base.id,base.principal_id,base.decision_hash,randomUUID(),operation,key()]);
  await denied(insert,[randomUUID(),base.id,base.principal_id,base.decision_hash,session,randomUUID(),key()]);
  await denied(insert,[randomUUID(),base.id,randomUUID(),base.decision_hash,session,operation,key()]);
  await denied(insert,[randomUUID(),base.id,base.principal_id,"f".repeat(64),session,operation,key()]);
  await denied(insert,[randomUUID(),base.id,base.principal_id,base.decision_hash,session,operation,base.delegation_public_key]);
  await client.query(insert,args);
  await denied("update public.crm_secretariat_session_review_grants set session_id=$2 where id=$1",[grant,randomUUID()]);
  await client.query("insert into public.crm_secretariat_session_review_nonces(grant_id,nonce,request_hash,expires_at) values($1,$2,$3,clock_timestamp()+interval '1 minute')",[grant,nonce,"b".repeat(64)]);
  await denied("insert into public.crm_secretariat_session_review_nonces(grant_id,nonce,request_hash,expires_at) values($1,$2,$3,clock_timestamp()+interval '1 minute')",[grant,nonce,"c".repeat(64)]);
  await denied("delete from public.crm_secretariat_session_review_nonces where grant_id=$1",[grant]);
  await denied("truncate public.crm_secretariat_session_review_grants",[]);
  await client.query("update public.crm_secretariat_session_review_grants set revoked_at=clock_timestamp() where id=$1",[grant]);
  await denied("update public.crm_secretariat_session_review_grants set revoked_at=null where id=$1",[grant]);
  const profile=await client.query(`select bool_and(relrowsecurity and relforcerowsecurity) as force_rls,
    bool_and(not has_table_privilege('novalure_app',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) as app_denied,
    bool_and(not has_table_privilege('novalure_tenant_app',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) as tenant_denied,
    bool_and(not exists(select 1 from aclexplode(coalesce(relacl,acldefault('r',relowner))) acl where acl.grantee=0)) as public_denied,
    bool_and(case when to_regrole('novalure_secretariat_booking_executor') is null then true
      else not has_table_privilege('novalure_secretariat_booking_executor',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') end) as executor_denied
    from pg_class where oid in ('public.crm_secretariat_session_review_grants'::regclass,'public.crm_secretariat_session_review_nonces'::regclass)`);
  assert.deepEqual(profile.rows[0],{force_rls:true,app_denied:true,tenant_denied:true,public_denied:true,executor_denied:true});
  await client.query("rollback");
  assert.equal((await client.query("select to_regclass('public.crm_secretariat_session_review_grants') is null as absent")).rows[0].absent,true);
  console.log("Synthetic registry binding, revocation, nonce, RLS/ACL including default-ACL and membership denials, and rollback: passed");
} finally {
  if(client){try{await client.query("rollback");}catch{}await client.end().catch(()=>{});}
  if(started)command(["-D",directory,"-m","fast","-t","15","-w","stop"]);
}
