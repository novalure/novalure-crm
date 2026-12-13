import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash,generateKeyPairSync,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";

// Existing synthetic fixture only; no production credential, role or write.
// A new NOLOGIN test owner, scoped EXECUTE leases, fixture copies and wrapper
// exist only inside a single rollback transaction. This is a read/lock probe,
// not MFA, an issuer, a personal Owner confirmation or a booking effect.
const require=createRequire(import.meta.url),{Client}=require("pg"),pgCtl=require("@embedded-postgres/windows-x64").pg_ctl;
const dir=path.resolve(".npm-cache/qa/sales-pg-Yq1OVO"),port=15439;
const run=args=>execFileSync(pgCtl,args,{stdio:"ignore",windowsHide:true});
const stage=name=>readFile(`migrations/staged/studio_secretariat_progress_${name}.sql`,"utf8");
const hash=()=>createHash("sha256").update(randomUUID()).digest("hex");
const key=()=>generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"der"}).toString("base64url");
let started=false,client,blocker;
try {
 run(["-D",dir,"-l",path.join(dir,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-t","15","-w","start"]);started=true;
 client=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await client.connect();
 const activation=(await client.query("select database_project,database_branch from public.crm_studio_source_activation")).rows[0];
 assert.equal((await client.query("select to_regrole('crm_secretariat_progress_owner') is null missing")).rows[0].missing,true);
 const baseline=(await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p
   where p.oid=any(array['public.crm_lock_active_member(uuid,uuid)'::regprocedure,'public.crm_lock_active_session(uuid,uuid)'::regprocedure,
    'public.crm_lock_project_access(uuid,uuid,boolean)'::regprocedure,'public.crm_lock_studio_service_source_grant(uuid,uuid,text,text)'::regprocedure]::oid[]) order by p.oid`)).rows;
 await client.query("begin");
 const original=(await client.query(`select g.id grant_id,g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.actor_user_id,
    s.studio_delegation_id from public.crm_secretariat_booking_pilot_grants g
    join public.crm_studio_source_grants s on s.id=g.source_grant_id and s.workload_id=g.principal_id
    join public.crm_studio_source_receipts r on r.workspace_id=g.workspace_id and r.operation_id=g.original_operation_id and r.synthetic_test
    where s.principal_kind='STUDIO_SERVICE' limit 1`)).rows[0];assert.ok(original,"synthetic source fixture required");
 const owner=(await client.query(`select u.id,i.id identity_id from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
    where u.workspace_id=$1 and u.role='owner' and u.status='active' and i.identity_purpose='human' and i.credential_state='active' limit 1`,[original.workspace_id])).rows[0];
 assert.ok(owner,"synthetic active human owner required");
 const principal=randomUUID(),delegation=randomUUID(),source=randomUUID(),grant=randomUUID(),otherGrant=randomUUID(),session=randomUUID();
 const start=new Date(Date.now()-10000).toISOString(),end=new Date(Date.now()+300000).toISOString();
 await client.query("update public.crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 and revoked_at is null",[original.principal_id]);
 const copy=async(table,id,changes)=>client.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},to_jsonb(x)||$2::jsonb)).* from public.${table} x where id=$1`,[id,JSON.stringify(changes)]);
 await copy("crm_studio_service_principals",original.principal_id,{id:principal,revoked_at:null,disabled:false,kill_switch_active:false,not_before:start,expires_at:end});
 await copy("crm_studio_service_delegations",original.studio_delegation_id,{id:delegation,workload_id:principal,revoked_at:null,disabled:false,not_before:start,expires_at:end});
 await copy("crm_studio_source_grants",original.source_grant_id,{id:source,workload_id:principal,studio_delegation_id:delegation,credential_hash:hash(),revoked_at:null,expires_at:end,owner_test_expires_at:end});
 await copy("crm_secretariat_booking_pilot_grants",original.grant_id,{id:grant,principal_id:principal,source_grant_id:source,decision_id:randomUUID(),delegation_public_key:key(),revoked_at:null,not_before:start,expires_at:end});
 await copy("crm_secretariat_booking_pilot_grants",grant,{id:otherGrant,actor_user_id:randomUUID(),decision_id:randomUUID(),delegation_public_key:key()});
 await client.query(`insert into public.auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
   values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '5 minutes')`,[session,hash(),owner.identity_id,owner.id,original.workspace_id]);
 await client.query("create role crm_secretariat_progress_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication");
 await client.query("grant crm_secretariat_progress_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
 await client.query("grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
 await client.query("grant crm_website_sales_service_identity_owner to neondb_owner with admin false,inherit false,set true granted by current_user");
 await client.query("grant create on schema public to crm_secretariat_progress_owner,crm_website_sales_metadata_owner,crm_website_sales_service_identity_owner");
 await client.query("set session authorization neondb_owner");
 await client.query("set local role crm_website_sales_service_identity_owner");
 await client.query(await readFile("migrations/staged/studio_secretariat_booking_owner_identity_scope.sql","utf8"));
 await client.query("reset role");await client.query(await readFile("migrations/staged/studio_secretariat_booking_owner_disabled_gate.sql","utf8"));
 await client.query("set local role crm_website_sales_service_identity_owner");
 await client.query(await readFile("migrations/staged/studio_secretariat_booking_owner_publication_identity.sql","utf8"));
 await client.query(await stage("session_deadline"));
 await client.query("savepoint staged_session_rights");
 await assert.rejects(client.query(await stage("session_rights")),e=>e.code==="42501"&&e.message==="SECRETARIAT_PROGRESS_SESSION_RIGHTS_NOT_QUALIFIED");
 await client.query("rollback to savepoint staged_session_rights");
 await client.query("grant execute on function public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid) to crm_secretariat_progress_owner");
 await client.query("reset role");await client.query("set local role crm_website_sales_metadata_owner");
 await client.query(await stage("source_scope"));
 await client.query("savepoint staged_source_rights");
 await assert.rejects(client.query(await stage("source_rights")),e=>e.code==="42501"&&e.message==="SECRETARIAT_PROGRESS_SOURCE_RIGHTS_NOT_QUALIFIED");
 await client.query("rollback to savepoint staged_source_rights");
 // Synthetic-only EXECUTE lease to the new NOLOGIN test owner.
 await client.query("grant execute on function public.crm_secretariat_progress_source_scope(uuid) to crm_secretariat_progress_owner");
 await client.query("reset role");
 await client.query("savepoint staged_scope_rights");
 await assert.rejects(client.query(await stage("scope_rights")),e=>e.code==="42501"&&e.message==="SECRETARIAT_PROGRESS_SCOPE_RIGHTS_NOT_QUALIFIED");
 await client.query("rollback to savepoint staged_scope_rights");
 await client.query("grant execute on function public.crm_lock_active_member(uuid,uuid),public.crm_lock_active_session(uuid,uuid),public.crm_lock_project_access(uuid,uuid,boolean) to crm_secretariat_progress_owner");
 for(const table of ["public.booking_reservations","public.crm_secretariat_booking_pilot_grants","public.crm_studio_source_grants"])
   assert.equal((await client.query("select has_table_privilege('crm_secretariat_progress_owner',$1,'SELECT') allowed",[table])).rows[0].allowed,false);
 assert.equal((await client.query("select pg_has_role('crm_secretariat_progress_owner','novalure_tenant_app','MEMBER') allowed")).rows[0].allowed,false);
 await client.query("set local role crm_secretariat_progress_owner");await client.query(await stage("scope_preflight"));
 const fn="public.crm_secretariat_progress_scope_preflight(uuid,uuid,uuid,uuid,uuid,uuid)";
 for(const role of ["novalure_app","novalure_tenant_app","novalure_secretariat_booking_executor"])
   assert.equal((await client.query("select has_function_privilege($1,$2::regprocedure,'execute') allowed",[role,fn])).rows[0].allowed,false);
 await client.query(`create function public.synthetic_progress_scope_probe(uuid,uuid,uuid,uuid,uuid,uuid) returns boolean language sql volatile
   security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_progress_scope_preflight($1,$2,$3,$4,$5,$6)'`);
 await client.query("revoke all on function public.synthetic_progress_scope_probe(uuid,uuid,uuid,uuid,uuid,uuid) from public");
 await client.query("grant execute on function public.synthetic_progress_scope_probe(uuid,uuid,uuid,uuid,uuid,uuid) to novalure_app");
 // Installer memberships/CREATE leases remain temporary until the enclosing
 // transaction rolls back; the session role is reset before runtime probes.
 await client.query("reset role");await client.query("reset session authorization");
 // The second connection takes a rollback-only table lock before the Source
 // read. It does not update fixture data or weaken a production guard.
 blocker=new Client({host:"127.0.0.1",port,user:"qa_admin",database:"neondb",connectionTimeoutMillis:4000});await blocker.connect();
 await blocker.query("begin");await blocker.query("set local lock_timeout='2s'");
 await blocker.query("lock table public.crm_studio_source_activation in access exclusive mode");
 const expiringSession=randomUUID();
 const deadline=(await client.query(`insert into public.auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
   values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '2 seconds') returning expires_at`,
   [expiringSession,hash(),owner.identity_id,owner.id,original.workspace_id])).rows[0].expires_at;
 await client.query("set session authorization novalure_app");
 await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",
   [activation.database_project,activation.database_branch,original.workspace_id,owner.id]);
 const invoke=async(w=original.workspace_id,p=original.project_id,a=owner.id,i=owner.identity_id,s=session,g=grant)=>(await client.query(
   "select public.synthetic_progress_scope_probe($1,$2,$3,$4,$5,$6) ok",[w,p,a,i,s,g])).rows[0].ok;
 const pending=invoke(original.workspace_id,original.project_id,owner.id,owner.identity_id,expiringSession,grant)
   .then(value=>({value}),error=>({error}));
 await blocker.query("select pg_sleep(0.3)");
 const waiting=(await blocker.query("select $1::int=any(pg_blocking_pids($2::int)) blocked",[blocker.processID,client.processID])).rows[0].blocked;
 assert.equal(waiting,true,"actual Source table lock must block the preflight");
 await blocker.query("select pg_sleep(2.2)");
 assert.equal((await blocker.query("select clock_timestamp()>$1::timestamptz expired",[deadline])).rows[0].expired,true);
 await blocker.query("rollback");await blocker.end();blocker=null;
 const timed=await pending;if(timed.error)throw timed.error;
 assert.equal(timed.value,false,"session expiring while Source waits must fail after the lock");
 await client.query("savepoint direct_denied");await assert.rejects(client.query(`select ${fn.replace(/\(.*$/,"")}($1,$2,$3,$4,$5,$6)`,
   [original.workspace_id,original.project_id,owner.id,owner.identity_id,session,grant]),e=>e.code==="42501");await client.query("rollback to savepoint direct_denied");
 assert.equal(await invoke(),true,"synthetic Owner project and real Source guards pass");
 assert.equal(await invoke(original.workspace_id,randomUUID()),false,"foreign project denied");
 assert.equal(await invoke(randomUUID()),false,"foreign workspace denied");
 assert.equal(await invoke(original.workspace_id,original.project_id,owner.id,owner.identity_id,session,otherGrant),false,"different grant actor denied");
 assert.equal(await invoke(original.workspace_id,original.project_id,randomUUID()),false,"different owner denied");
 assert.equal(await invoke(original.workspace_id,original.project_id,owner.id,owner.identity_id,randomUUID()),false,"different session denied");
 await client.query("reset session authorization");await client.query("rollback");
 assert.equal((await client.query("select to_regrole('crm_secretariat_progress_owner') is null missing")).rows[0].missing,true);
 assert.deepEqual((await client.query(`select p.oid::text oid,p.proowner::text owner,p.proacl::text acl from pg_proc p
   where p.oid=any($1::oid[]) order by p.oid`,[baseline.map(x=>x.oid)])).rows,baseline);
 console.log("PASS: isolated NOLOGIN scope owner, real synthetic project/source guards, foreign project/workspace/service actor denied; all rights and data rolled back; no MFA/issuer/provider proof");
} finally {
 if(blocker){try{await blocker.query("rollback");}catch{}await blocker.end().catch(()=>{});}
 if(client){try{await client.query("rollback");}catch{}await client.end().catch(()=>{});}
 if(started)run(["-D",dir,"-m","fast","-t","15","-w","stop"]);
}
