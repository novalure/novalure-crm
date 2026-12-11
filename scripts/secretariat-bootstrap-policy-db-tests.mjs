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
 const digestColumn=(await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_pilot_grants'::regclass and attname='test_recipient_digest' and not attisdropped) present")).rows[0].present;
 if(!digestColumn)await client.query("alter table public.crm_secretariat_booking_pilot_grants add column test_recipient_digest text not null default repeat('0',64)");
 const original=(await client.query(`select g.id grant_id,g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.actor_user_id,
    s.studio_delegation_id from public.crm_secretariat_booking_pilot_grants g
    join public.crm_studio_source_grants s on s.id=g.source_grant_id and s.workload_id=g.principal_id
    join public.crm_studio_source_receipts r on r.workspace_id=g.workspace_id and r.operation_id=g.original_operation_id and r.synthetic_test
    where s.principal_kind='STUDIO_SERVICE' limit 1`)).rows[0];assert.ok(original,"synthetic source fixture required");
 const owner=(await client.query(`select u.id,i.id identity_id from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
    where u.workspace_id=$1 and u.role='owner' and u.status='active' and i.identity_purpose='human' and i.credential_state='active' limit 1`,[original.workspace_id])).rows[0];
 assert.ok(owner,"synthetic active human owner required");
 const principal=randomUUID(),delegation=randomUUID(),source=randomUUID(),grant=randomUUID(),otherGrant=randomUUID(),session=randomUUID();
 const recipientDigest=createHash('sha256').update('bootstrap.synthetic@example.invalid').digest('hex');
 await client.query("update public.contacts set email='bootstrap.synthetic@example.invalid' where id=(select target_contact_id from public.crm_secretariat_booking_pilot_grants where id=$1)",[original.grant_id]);
 const start=new Date(Date.now()-10000).toISOString(),end=new Date(Date.now()+300000).toISOString();
 await client.query("update public.crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 and revoked_at is null",[original.principal_id]);
 const copy=async(table,id,changes)=>client.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},to_jsonb(x)||$2::jsonb)).* from public.${table} x where id=$1`,[id,JSON.stringify(changes)]);
 await copy("crm_studio_service_principals",original.principal_id,{id:principal,revoked_at:null,disabled:false,kill_switch_active:false,not_before:start,expires_at:end});
 await copy("crm_studio_service_delegations",original.studio_delegation_id,{id:delegation,workload_id:principal,revoked_at:null,disabled:false,not_before:start,expires_at:end});
 await copy("crm_studio_source_grants",original.source_grant_id,{id:source,workload_id:principal,studio_delegation_id:delegation,credential_hash:hash(),revoked_at:null,expires_at:end,owner_test_expires_at:end});
 await copy("crm_secretariat_booking_pilot_grants",original.grant_id,{id:grant,principal_id:principal,source_grant_id:source,decision_id:randomUUID(),delegation_public_key:key(),revoked_at:null,not_before:start,expires_at:end,test_recipient_digest:recipientDigest});
 await copy("crm_secretariat_booking_pilot_grants",grant,{id:otherGrant,actor_user_id:randomUUID(),decision_id:randomUUID(),delegation_public_key:key()});
 const syntheticGrant=(await client.query('select * from public.crm_secretariat_booking_pilot_grants where id=$1',[grant])).rows[0];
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

 await client.query("set session authorization neondb_owner");await client.query("set local role crm_website_sales_metadata_owner");
 await client.query(await readFile('migrations/staged/studio_secretariat_bootstrap_grant_scope.sql','utf8'));
 const grantRights=await readFile('migrations/staged/studio_secretariat_bootstrap_grant_rights.sql','utf8');
 const grantStop="raise exception 'SECRETARIAT_BOOTSTRAP_GRANT_RIGHTS_NOT_QUALIFIED' using errcode='42501';";
 await client.query('savepoint grant_guard');await assert.rejects(client.query(grantRights),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_BOOTSTRAP_GRANT_RIGHTS_NOT_QUALIFIED'));await client.query('rollback to savepoint grant_guard');
 await client.query(grantRights.replace(grantStop,'null;')); // synthetic-only lease
 await client.query('reset role');await client.query('set local role crm_secretariat_progress_owner');
 const policyStage=await readFile('migrations/staged/studio_secretariat_bootstrap_policy.sql','utf8');
 const policyStop="raise exception 'SECRETARIAT_BOOTSTRAP_NOT_QUALIFIED' using errcode='42501';";
 await client.query('savepoint policy_guard');await assert.rejects(client.query(policyStage),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_BOOTSTRAP_NOT_QUALIFIED'));await client.query('rollback to savepoint policy_guard');
 await client.query('savepoint policy_default_acl');
 await client.query('alter default privileges grant select on tables to crm_website_sales_service_identity_owner');
 await assert.rejects(client.query(policyStage.replace(policyStop,'null;')),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_BOOTSTRAP_POLICY_ACL_DENIED'),'foreign default table ACL denied');
 await client.query('rollback to savepoint policy_default_acl');
 await client.query('reset role');await client.query('reset session authorization');
 await client.query('savepoint policy_foreign_member');
 await client.query('grant crm_secretariat_progress_owner to novalure_tenant_app with admin false,inherit false,set true');
 await client.query('set session authorization neondb_owner');await client.query('set local role crm_secretariat_progress_owner');
 await assert.rejects(client.query(policyStage.replace(policyStop,'null;')),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_BOOTSTRAP_POLICY_ACL_DENIED'),'foreign NOINHERIT/SET member denied');
 await client.query('rollback to savepoint policy_foreign_member');
 await client.query('set session authorization neondb_owner');await client.query('set local role crm_secretariat_progress_owner');
 await client.query(policyStage.replace(policyStop,'null;')); // synthetic-only staged install
 await client.query('reset role');
 const contactRights=await readFile('migrations/staged/studio_secretariat_bootstrap_contact_rights.sql','utf8');
 const contactStop="raise exception 'SECRETARIAT_BOOTSTRAP_CONTACT_NOT_QUALIFIED' using errcode='42501';";
 await client.query('savepoint contact_guard');await assert.rejects(client.query(contactRights),e=>e.code==='42501'&&e.message.includes('SECRETARIAT_BOOTSTRAP_CONTACT_NOT_QUALIFIED'));await client.query('rollback to savepoint contact_guard');
 await client.query(contactRights.replace(contactStop,'null;')); // synthetic-only RLS lease
 await client.query('set local role crm_secretariat_progress_owner');
 const policy=randomUUID();
 await client.query(`insert into public.crm_secretariat_bootstrap_test_policies(id,workspace_id,project_id,grant_id,original_operation_id,lead_id,organizer_id,contact_id,recipient_digest,selected_start,selected_end,not_before,expires_at,purpose)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '3 minutes','SYNTHETIC_INTERNAL_TEST')`,
   [policy,syntheticGrant.workspace_id,syntheticGrant.project_id,grant,syntheticGrant.original_operation_id,syntheticGrant.original_lead_id,
    syntheticGrant.organizer_id,syntheticGrant.target_contact_id,syntheticGrant.test_recipient_digest,syntheticGrant.selected_start,syntheticGrant.selected_end]);
 await client.query(`create function public.synthetic_bootstrap_probe(uuid,uuid,uuid,uuid,uuid,uuid,uuid) returns boolean language sql volatile security definer set search_path=pg_catalog,public
  as 'select public.crm_secretariat_bootstrap_contact_probe($1,$2,$3,$4,$5,$6,$7)'`);
 await client.query(`create function public.synthetic_bootstrap_issuer(uuid,uuid,uuid,uuid,uuid,uuid,uuid) returns boolean language sql volatile security definer set search_path=pg_catalog,public
  as 'select public.crm_secretariat_bootstrap_issuer($1,$2,$3,$4,$5,$6,$7)'`);
 for(const name of ['synthetic_bootstrap_probe','synthetic_bootstrap_issuer']) {
  await client.query(`revoke all on function public.${name}(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from public`);
  await client.query(`grant execute on function public.${name}(uuid,uuid,uuid,uuid,uuid,uuid,uuid) to novalure_app`);
 }
 await client.query('reset role');await client.query('reset session authorization');
 await client.query('set session authorization novalure_app');
 await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[activation.database_project,activation.database_branch,original.workspace_id,owner.id]);
 const args=[policy,original.workspace_id,original.project_id,owner.id,owner.identity_id,session,grant];
 const probe=async values=>{await client.query('savepoint probe');const r=(await client.query('select public.synthetic_bootstrap_probe($1,$2,$3,$4,$5,$6,$7) ok',values)).rows[0].ok;await client.query('rollback to savepoint probe');return r;};
 assert.equal(await probe(args),true,'synthetic policy and contact match under real source/session gates');
 for(let i=0;i<2;i++) {
  assert.equal((await client.query('select public.synthetic_bootstrap_probe($1,$2,$3,$4,$5,$6,$7) ok',args)).rows[0].ok,true,'successive valid calls remain possible in the same transaction');
  assert.equal((await client.query("select nullif(current_setting('app.secretariat_bootstrap_policy',true),'') is null clean")).rows[0].clean,true,'selector cleared after successful call');
 }
 assert.equal(await probe([args[0],args[1],randomUUID(),...args.slice(3)]),false,'foreign project denied');
 assert.equal(await probe([randomUUID(),...args.slice(1)]),false,'foreign policy denied');
 await client.query('savepoint changed_address');await client.query('reset session authorization');
 await client.query("update public.contacts set email='other.synthetic@example.invalid' where id=(select target_contact_id from public.crm_secretariat_booking_pilot_grants where id=$1)",[grant]);
 await client.query('set session authorization novalure_app');
 assert.equal((await client.query('select public.synthetic_bootstrap_probe($1,$2,$3,$4,$5,$6,$7) ok',args)).rows[0].ok,false,'changed actual recipient denied');
 assert.equal((await client.query("select nullif(current_setting('app.secretariat_bootstrap_policy',true),'') is null clean")).rows[0].clean,true,'selector cleared after denied contact');
 await client.query('reset session authorization');await client.query('rollback to savepoint changed_address');await client.query('set session authorization novalure_app');
 await client.query('savepoint expired_policy');await client.query('reset session authorization');await client.query('set session authorization neondb_owner');await client.query('set local role crm_secretariat_progress_owner');
 await client.query("update public.crm_secretariat_bootstrap_test_policies set not_before=clock_timestamp()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 minute' where id=$1",[policy]);
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 assert.equal(await probe(args),false,'expired synthetic policy denied');
 await client.query('reset session authorization');await client.query('rollback to savepoint expired_policy');await client.query('set session authorization novalure_app');
 assert.equal((await client.query('select public.synthetic_bootstrap_issuer($1,$2,$3,$4,$5,$6,$7) ok',args)).rows[0].ok,false,'issuer remains hard denied');
 await client.query('reset session authorization');await client.query('rollback');
 console.log('PASS: synthetic bootstrap policy/contact probe and negatives; issuer denied, no provenance or live approval established');
} finally {
 try{await client?.query('rollback');}catch{}await client?.end().catch(()=>{});
 if(started)run(['-D',dir,'-m','fast','-t','15','-w','stop']);
}
