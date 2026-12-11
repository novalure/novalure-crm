import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Reuses only the synthetic local fixture. Every change and test-only wrapper
// is in a rolled-back transaction. No provider, production data or URL.
const require=createRequire(import.meta.url),{Client}=require('pg');
const pgCtl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(pgCtl,args,{stdio:'ignore',windowsHide:true});
const client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});
const sha=s=>createHash('sha256').update(s).digest('hex');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):x;
const bytes=x=>JSON.stringify(canonical(x));
let started=false;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 await client.connect();await client.query('begin');
 const original=(await client.query(`select g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.actor_user_id,
   g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
   to_char(g.original_accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') accepted_at,
   g.receiver_deployment_id,g.receiver_revision,d.id delegation_id,d.scopes,l.contact_id,l.version
   from crm_secretariat_booking_pilot_grants g join crm_studio_source_grants s on s.id=g.source_grant_id
   join crm_studio_service_delegations d on d.id=s.studio_delegation_id and d.effect_authority_class='STUDIO_READ'
   join crm_studio_source_receipts r on r.workspace_id=g.workspace_id and r.operation_id=g.original_operation_id and r.synthetic_test
   join leads l on l.id=g.original_lead_id and l.workspace_id=g.workspace_id limit 1`)).rows[0];
 assert.ok(original,'synthetic predecessor fixture required');
 assert.ok(original.scopes.includes('crm.studio.intake.confirm'),'read delegation requires existing intake scope');
 const principal=randomUUID(),delegation=randomUUID(),source=randomUUID();
 await client.query('update crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 and revoked_at is null',[original.principal_id]);
 const copy=async(table,id,changes)=>client.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},to_jsonb(x)||$2::jsonb)).* from public.${table} x where id=$1`,[id,JSON.stringify(changes)]);
 const start=new Date(Date.now()-10000).toISOString(),end=new Date(Date.now()+300000).toISOString();
 await copy('crm_studio_service_principals',original.principal_id,{id:principal,revoked_at:null,disabled:false,kill_switch_active:false,not_before:start,expires_at:end});
 await copy('crm_studio_service_delegations',original.delegation_id,{id:delegation,workload_id:principal,revoked_at:null,disabled:false,not_before:start,expires_at:end});
 await copy('crm_studio_source_grants',original.source_grant_id,{id:source,workload_id:principal,studio_delegation_id:delegation,credential_hash:sha(randomUUID()),revoked_at:null,expires_at:end,owner_test_expires_at:end});
 const followupOriginal={operationId:original.original_operation_id,revision:original.original_revision,payloadHash:original.original_payload_hash,
  leadId:original.original_lead_id,submissionId:original.original_submission_id,acceptedAt:original.accepted_at};
 const expectedLeadVersion=Number(original.version),qualification={outcome:'needs_information',summary:'Synthetic historical needs information',missingInformation:[]};
 const payload={contractVersion:'crm-studio-followup-v1',original:followupOriginal,expectedLeadVersion,qualification},payloadBytes=bytes(payload),digest=sha(payloadBytes);
 const task=randomUUID(),receipt=randomUUID(),audit=randomUUID();
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[original.workspace_id,original.actor_user_id]);
 await client.query(`insert into public.tasks(id,workspace_id,project_id,contact_id,lead_id,title,data_classification,data_purpose)
  values($1,$2,$3,$4,$5,'Synthetic follow-up','NOVALURE_INTERNAL','crm_sales')`,[task,original.workspace_id,original.project_id,original.contact_id,original.original_lead_id]);
 await client.query(`update public.leads set metadata=metadata||jsonb_build_object('studioFollowup',$2::jsonb),version=version+1 where id=$1`,
  [original.original_lead_id,JSON.stringify({original:followupOriginal,qualification,commandDigest:digest,nextTaskId:task})]);
 const response={status:'COMMITTED',persisted:true,receipt:{receiptId:receipt,original:followupOriginal,commandDigest:digest,nextTaskId:task,leadVersion:expectedLeadVersion+1}};
 await client.query(`insert into public.audit_logs(id,workspace_id,project_id,actor_user_id,action,entity_type,entity_id) values($1,$2,$3,$4,'studio.followup.confirm','crm_command',$5)`,
  [audit,original.workspace_id,original.project_id,original.actor_user_id,original.original_lead_id]);
 const insertReceipt=async value=>client.query(`insert into public.crm_command_receipts(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,request_hash,response,audit_reference,correlation_id,data_classification,data_purpose)
  values($1,$2,$3,$4,'studio.followup.confirm',$5,public.crm_studio_followup_uuid('crm-studio-followup-v1:effect',$6)::text,$7,$8::jsonb,$9,$10,'NOVALURE_INTERNAL','crm_sales')`,
  [receipt,original.workspace_id,original.project_id,original.actor_user_id,original.original_lead_id,original.original_operation_id,digest,JSON.stringify(value),audit,randomUUID()]);
 await client.query('set session authorization neondb_owner');
 await client.query('grant crm_website_sales_metadata_owner to neondb_owner with admin false,inherit false,set true granted by current_user');
 await client.query('grant create on schema public to crm_website_sales_metadata_owner');
 await client.query('set local role crm_website_sales_metadata_owner');
 await client.query('savepoint hostile_default_acl');
 await client.query('alter default privileges grant execute on functions to qa_admin');
 await assert.rejects(client.query(await readFile('migrations/staged/studio_secretariat_qualified_source.sql','utf8')),
  e=>e.code==='42501'&&e.message.includes('SECRETARIAT_QUALIFIED_SOURCE_ACL_DENIED'),'hostile default ACL blocks installation');
 await client.query('rollback to savepoint hostile_default_acl');
 await client.query(await readFile('migrations/staged/studio_secretariat_qualified_source.sql','utf8'));
 const fn='public.crm_secretariat_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint)';
 const helper='public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)';
 const core='public.crm_secretariat_followup_receipt_identity_core(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,text)';
 const needs='public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)';
 for(const f of [fn,helper,core,needs]) {
  for(const role of ['novalure_app','novalure_tenant_app','novalure_secretariat_booking_executor'])
   assert.equal((await client.query('select has_function_privilege($1,$2::regprocedure,\'execute\') allowed',[role,f])).rows[0].allowed,false,`${role} cannot execute`);
  assert.equal((await client.query(`select exists(select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') allowed`,[f])).rows[0].allowed,false,'PUBLIC cannot execute');
 }
 await client.query(`create function public.synthetic_test_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint) returns boolean language sql volatile security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_qualified_source($1,$2,$3,$4,$5,$6,$7,$8)'`);
 await client.query('revoke all on function public.synthetic_test_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint) from public');
 await client.query('grant execute on function public.synthetic_test_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint) to novalure_tenant_app');
 await client.query(`create function public.synthetic_test_followup_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) returns boolean language sql volatile security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_followup_test_needs_information($1,$2,$3,$4,$5,$6,$7,$8,$9)'`);
 await client.query('revoke all on function public.synthetic_test_followup_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) from public');
 await client.query('grant execute on function public.synthetic_test_followup_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) to novalure_tenant_app');
 await client.query(`create function public.synthetic_test_null_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) returns boolean language sql volatile security definer set search_path=pg_catalog,public as 'select public.crm_secretariat_followup_receipt_identity_core($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL)'`);
 await client.query('revoke all on function public.synthetic_test_null_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) from public');
 await client.query('grant execute on function public.synthetic_test_null_receipt(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) to novalure_tenant_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_website_sales_metadata_owner');
 await client.query('revoke crm_website_sales_metadata_owner from neondb_owner granted by current_user');await client.query('reset session authorization');
 const activation=(await client.query('select database_project,database_branch from public.crm_studio_source_activation')).rows[0];
 // The reusable fixture does not install the application login membership;
 // create it only in this rolled-back synthetic transaction.
 await client.query('grant novalure_tenant_app to novalure_app with admin false,inherit false,set true');
 // Insert a wrong embedded response ID without bypassing the immutable
 // receipt trigger. Roll back this entire synthetic row before the valid case.
 await client.query('savepoint mismatched_response_id');
 await insertReceipt({...response,receipt:{...response.receipt,receiptId:randomUUID()}});
 await client.query('set session authorization novalure_app');await client.query('set local role novalure_tenant_app');
 await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[activation.database_project,activation.database_branch,original.workspace_id,original.actor_user_id]);
 const mismatchDeadline=Math.floor(Date.now()/1000)+240;
 assert.equal((await client.query('select public.synthetic_test_followup_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9) ok',
  [payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,original.contact_id,receipt,mismatchDeadline])).rows[0].ok,false,'row ID matching but embedded response ID differs');
 await client.query('reset role');await client.query('reset session authorization');await client.query('rollback to savepoint mismatched_response_id');
 await insertReceipt(response);
 await client.query('set session authorization novalure_app');await client.query('set local role novalure_tenant_app');
 await client.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[activation.database_project,activation.database_branch,original.workspace_id,original.actor_user_id]);
 const deadline=Math.floor(Date.now()/1000)+240;
 const invoke=async(command=payloadBytes,p=principal,d=delegation,s=source,until=deadline,receiptId=receipt)=>(await client.query('select public.synthetic_test_qualified_source($1,$2,$3,$4,$5,$6,$7,$8) ok',[p,d,s,original.receiver_deployment_id,original.receiver_revision,command,receiptId,until])).rows[0].ok;
 const invokeHelper=async(command=payloadBytes,w=original.workspace_id,p=original.project_id,op=original.original_operation_id,
   lead=original.original_lead_id,submission=original.original_submission_id,contact=original.contact_id,until=deadline,receiptId=receipt)=>
  (await client.query('select public.synthetic_test_followup_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9) ok',[command,w,p,op,lead,submission,contact,receiptId,until])).rows[0].ok;
 await client.query('savepoint direct_denied');
 await assert.rejects(client.query(`select public.crm_secretariat_qualified_source($1,$2,$3,$4,$5,$6,$7,$8)`,[principal,delegation,source,original.receiver_deployment_id,original.receiver_revision,payloadBytes,receipt,deadline]),e=>e.code==='42501','direct tenant execution denied');
 await client.query('rollback to savepoint direct_denied');
 await client.query('savepoint helper_direct_denied');
 await assert.rejects(client.query('select public.crm_secretariat_followup_test_needs_information($1,$2,$3,$4,$5,$6,$7,$8,$9)',
  [payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,original.contact_id,receipt,deadline]),e=>e.code==='42501','direct helper execution denied');
 await client.query('rollback to savepoint helper_direct_denied');
 assert.equal(await invokeHelper(),true,'private helper matches synthetic receipt');
 assert.equal((await client.query('select public.synthetic_test_null_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9) ok',
  [payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,original.contact_id,receipt,deadline])).rows[0].ok,false,'NULL outcome denied');
 await client.query('reset role');await client.query('reset session authorization');await client.query('savepoint live_mode');
 await client.query("update public.form_submissions set mode='live' where id=$1",[original.original_submission_id]);
 await client.query('set session authorization novalure_app');await client.query('set local role novalure_tenant_app');
 assert.equal(await invokeHelper(),false,'live submission cannot use synthetic needs-information wrapper');
 await client.query('reset role');await client.query('reset session authorization');await client.query('rollback to savepoint live_mode');
 await client.query('set session authorization novalure_app');await client.query('set local role novalure_tenant_app');

 assert.equal(await invokeHelper(payloadBytes,original.workspace_id,randomUUID()),false,'helper rejects foreign project');
 assert.equal(await invokeHelper(payloadBytes,original.workspace_id,original.project_id,randomUUID()),false,'helper rejects foreign original');
 assert.equal(await invokeHelper(payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,randomUUID()),false,'helper rejects foreign contact');
 assert.equal(await invokeHelper(bytes({...payload,qualification:{...qualification,outcome:'sufficient_for_internal_follow_up'}})),false,'historical outcome cannot be relabelled');
 assert.equal(await invokeHelper(payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,original.contact_id,Math.floor(Date.now()/1000)-1),false,'helper rejects expired request');
 assert.equal(await invokeHelper(payloadBytes,original.workspace_id,original.project_id,original.original_operation_id,original.original_lead_id,original.original_submission_id,original.contact_id,deadline,randomUUID()),false,'helper rejects foreign receipt ID');
 assert.equal(await invoke(),false,'historical needs information is not qualified');
 await client.query('reset role');await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query('select to_regprocedure($1) is null missing',[fn])).rows[0].missing,true,'rollback removed staged function');
 assert.equal((await client.query('select to_regprocedure($1) is null missing',[helper])).rows[0].missing,true,'rollback removed private helper');
 console.log('PASS: isolated historical needs-information receipt identity and negative cases; no synthetic qualification, selection or booking authority');
} finally {
 try{await client.query('rollback');}catch{} await client.end().catch(()=>{});
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
