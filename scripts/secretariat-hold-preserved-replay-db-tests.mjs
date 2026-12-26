import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';
// Only this authorized synthetic DB is changed and retained. The obsolete
// UNIQUE constraint and backing index are replaced; no data rows are deleted.
const require=createRequire(import.meta.url),{Client}=require('pg'),pgCtl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO'),port=15439,database='synthetic_secretariat_hold_replay_20261211';
const options={host:'127.0.0.1',port,database,connectionTimeoutMillis:4000};
const run=args=>execFileSync(pgCtl,args,{stdio:'ignore',windowsHide:true});
let started=false,admin,executor;
try {
  run(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port}`,'-t','15','-w','start']);started=true;
  admin=new Client({...options,user:'qa_admin'});await admin.connect();
  assert.equal((await admin.query('select current_database()=$1 as exact',[database])).rows[0].exact,true);
  assert.equal((await admin.query('select count(*)::int n from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()')).rows[0].n,0);
  await admin.query('begin');
  const profileSql=`select c.oid::text oid,pg_get_userbyid(c.relowner) owner,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text acl,
    (select count(*)::int from public.crm_secretariat_booking_claim_bindings) rows,
    (select encode(public.digest(convert_to(coalesce(string_agg(to_jsonb(b)::text,E'\\n' order by b.grant_id,b.nonce),''),'UTF8'),'sha256'),'hex') from public.crm_secretariat_booking_claim_bindings b) rows_digest,
    (select jsonb_agg(jsonb_build_array(k.conname,k.contype,pg_get_constraintdef(k.oid)) order by k.conname) from pg_constraint k where k.conrelid=c.oid and k.conname<>'crm_secretariat_booking_claim_binding_grant_id_operation_id_key') other_constraints,
    (select jsonb_agg(jsonb_build_array(t.tgname,t.tgenabled,t.tgtype,pg_get_triggerdef(t.oid)) order by t.tgname) from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal) triggers,
    (select jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polpermissive,p.polroles,pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) order by p.polname) from pg_policy p where p.polrelid=c.oid) policies
    from pg_class c where c.oid='public.crm_secretariat_booking_claim_bindings'::regclass`;
  const before=(await admin.query(profileSql)).rows[0];
  assert.equal(before.owner,'crm_website_sales_metadata_owner');assert.equal(before.relrowsecurity,true);assert.equal(before.relforcerowsecurity,true);assert.equal(before.rows,1);
  const constraint=(await admin.query(`select pg_get_constraintdef(k.oid) definition,pg_get_indexdef(k.conindid) index_definition from pg_constraint k
    where k.conrelid='public.crm_secretariat_booking_claim_bindings'::regclass and k.contype='u'
    and k.conname='crm_secretariat_booking_claim_binding_grant_id_operation_id_key'`)).rows;
  assert.equal(constraint.length,1);assert.equal(constraint[0].definition,'UNIQUE (grant_id, operation_id)');
  assert.match(constraint[0].index_definition,/CREATE UNIQUE INDEX .* USING btree \(grant_id, operation_id\)$/);
  assert.equal((await admin.query("select to_regclass('public.secretariat_claim_binding_operation') is null absent")).rows[0].absent,true);
  assert.equal((await admin.query("select count(*)::int n from pg_constraint where confrelid='public.crm_secretariat_booking_claim_bindings'::regclass")).rows[0].n,0);
  assert.equal((await admin.query("select has_schema_privilege('crm_website_sales_metadata_owner','public','CREATE') allowed")).rows[0].allowed,false,'temporary CREATE lease must be absent first');
  await admin.query('grant create on schema public to crm_website_sales_metadata_owner');
  await admin.query('set local role crm_website_sales_metadata_owner');
  await admin.query('alter table public.crm_secretariat_booking_claim_bindings drop constraint crm_secretariat_booking_claim_binding_grant_id_operation_id_key');
  await admin.query('create index secretariat_claim_binding_operation on public.crm_secretariat_booking_claim_bindings(grant_id,operation_id)');
  await admin.query('reset role');
  await admin.query('revoke create on schema public from crm_website_sales_metadata_owner');
  assert.deepEqual((await admin.query(profileSql)).rows[0],before,'all binding rows and unrelated profile preserved');
  const index=(await admin.query("select i.indisunique,pg_get_indexdef(i.indexrelid) definition from pg_index i where i.indexrelid='public.secretariat_claim_binding_operation'::regclass")).rows[0];
  assert.equal(index.indisunique,false);assert.match(index.definition,/ USING btree \(grant_id, operation_id\)$/);
  const rows=await admin.query(`select g.id grant_id,g.principal_id,g.source_grant_id,g.actor_user_id,g.workspace_id,g.hold_key,g.selected_start,
    d.decision_hash,dep.id delegation_id,c.email,a.database_project,a.database_branch
    from crm_secretariat_booking_claim_bindings b join crm_secretariat_booking_pilot_grants g on g.id=b.grant_id
    join crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
    join crm_studio_source_grants src on src.id=g.source_grant_id join crm_studio_service_delegations dep on dep.id=src.studio_delegation_id
    join contacts c on c.id=g.target_contact_id and c.workspace_id=g.workspace_id cross join crm_studio_source_activation a
    where b.action='hold' and c.email like '%@example.invalid'`);
  assert.equal(rows.rowCount,1,'one prior synthetic Hold required');const x=rows.rows[0];
  const principal=randomUUID(),delegation=randomUUID(),source=randomUUID(),grant=randomUUID(),decision=randomUUID();
  const sessionId=randomUUID(),operationId=randomUUID(),tokenHash=createHash('sha256').update(randomUUID()).digest('hex');
  const rateHash=createHash('sha256').update(randomUUID()).digest('hex');
  const notBefore=new Date(Date.now()-10000).toISOString(),expiry=new Date(Date.now()+300000).toISOString();
  await admin.query('create table public.synthetic_replay_principal_archive (original jsonb not null)');
  await admin.query('insert into public.synthetic_replay_principal_archive select to_jsonb(p) from public.crm_studio_service_principals p where id=$1',[x.principal_id]);
  assert.equal((await admin.query('select count(*)::int n from public.synthetic_replay_principal_archive')).rows[0].n,1);
  await admin.query('update public.crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 and revoked_at is null',[x.principal_id]);
  const copy=async (table,id,fields)=>admin.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},to_jsonb(t)||$2::jsonb)).* from public.${table} t where id=$1`,[id,JSON.stringify(fields)]);
  await copy('crm_studio_service_principals',x.principal_id,{id:principal,revoked_at:null,disabled:false,kill_switch_active:false,not_before:notBefore,expires_at:expiry});
  await copy('crm_studio_service_delegations',x.delegation_id,{id:delegation,workload_id:principal,revoked_at:null,disabled:false,not_before:notBefore,expires_at:expiry});
  await copy('crm_studio_source_grants',x.source_grant_id,{id:source,workload_id:principal,studio_delegation_id:delegation,credential_hash:createHash('sha256').update(randomUUID()).digest('hex'),revoked_at:null,expires_at:expiry,owner_test_expires_at:expiry});
  const key=generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).toString('base64url');
  await copy('crm_secretariat_booking_pilot_grants',x.grant_id,{id:grant,principal_id:principal,source_grant_id:source,decision_id:decision,delegation_public_key:key,revoked_at:null,not_before:notBefore,expires_at:expiry});
  await admin.query(`insert into crm_secretariat_booking_owner_decisions select (jsonb_populate_record(null::crm_secretariat_booking_owner_decisions,
    to_jsonb(d)||jsonb_build_object('grant_id',$2::uuid,'decision_id',$3::uuid))).* from crm_secretariat_booking_owner_decisions d where d.grant_id=$1`,[x.grant_id,grant,decision]);
  // Temporary executor lease belongs only to this preserved synthetic DB.
  assert.equal((await admin.query("select has_schema_privilege('crm_website_sales_metadata_owner','public','CREATE') allowed")).rows[0].allowed,false,'temporary CREATE lease must be absent first');
  await admin.query('grant create on schema public to crm_website_sales_metadata_owner');
  await admin.query('set local role crm_website_sales_metadata_owner');
  await admin.query(`create function public.synthetic_test_issue_successor(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) returns text
    language plpgsql volatile security definer set search_path=pg_catalog,public as $test$ begin
    if public.crm_secretariat_booking_executor_consume($2,$3,encode(public.digest(convert_to($5,'UTF8'),'sha256'),'hex'),$4,$9,$1) is not true then return 'NONCE_DENIED';end if;
    return public.crm_secretariat_booking_executor_issue_session($1,$2,$3,$4,$5,$6,$7,$8,'${rateHash}'); end $test$`);
  await admin.query('revoke all on function public.synthetic_test_issue_successor(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) from public');
  await admin.query('grant execute on function public.synthetic_test_issue_successor(uuid,uuid,text,uuid,text,uuid,uuid,text,bigint) to novalure_secretariat_booking_executor');
  await admin.query('reset role');await admin.query('revoke create on schema public from crm_website_sales_metadata_owner');
  const body=JSON.stringify({idempotencyKey:x.hold_key,recipientEmail:x.email.toLowerCase(),recipientName:'',startsAt:x.selected_start.toISOString()});
  const request=`{"action":"hold","body":${body}}`;
  const issueRequest=JSON.stringify({action:'session',body:{operationId,sessionId,tokenHash}}),expiresSeconds=Math.floor(Date.now()/1000)+120;
  await admin.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[x.database_project,x.database_branch,x.workspace_id,x.actor_user_id]);
  await admin.query('set session authorization novalure_secretariat_booking_executor');
  assert.equal((await admin.query('select public.synthetic_test_issue_successor($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
    [principal,grant,x.decision_hash,randomUUID(),issueRequest,operationId,sessionId,tokenHash,expiresSeconds])).rows[0].result,'CREATED');
  const first=(await admin.query('select public.synthetic_test_hold($1,$2,$3,$4,$5,$6,$7,$8) result',
    [principal,grant,x.decision_hash,sessionId,randomUUID(),request,body,expiresSeconds])).rows[0].result;
  assert.equal(first.claimed,true);
  await admin.query('commit');
  await admin.query('reset session authorization');
  executor=new Client({...options,user:'novalure_secretariat_booking_executor'});await executor.connect();
  await executor.query('begin');
  await executor.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[x.database_project,x.database_branch,x.workspace_id,x.actor_user_id]);
  const result=(await executor.query('select public.synthetic_test_hold($1,$2,$3,$4,$5,$6,$7,$8) result',
    [principal,grant,x.decision_hash,sessionId,randomUUID(),request,body,expiresSeconds])).rows[0].result;
  assert.equal(result.claimed,false);assert.equal(result.operationId,first.operationId);assert.equal(result.coreKey,first.coreKey);
  await executor.query('commit');
  const evidence=(await admin.query(`select
    (select count(*)::int from crm_secretariat_booking_claim_bindings where grant_id=$1 and operation_id=$2) bindings,
    (select count(*)::int from booking_channel_operations where session_id=$3 and action='hold') operations,
    (select hold_count from booking_channel_sessions where id=$3) hold_count,
    (select request_count from booking_channel_sessions where id=$3) request_count,
    (select attempts from booking_channel_rate_buckets b join booking_channel_sessions s on s.publication_id=b.publication_id and s.ip_hash=b.ip_hash where s.id=$3 and b.kind='hold') hold_attempts`,[grant,first.operationId,sessionId])).rows[0];
  assert.deepEqual(evidence,{bindings:2,operations:1,hold_count:1,request_count:2,hold_attempts:1});
  console.log('PASS: committed synthetic Hold replayed in a new transaction; one operation, one Hold budget, two nonce bindings; test database retained');
} finally {
  if(executor){try{await executor.query('rollback');}catch{}await executor.end().catch(()=>{});}
  if(admin){try{await admin.query('rollback');}catch{}await admin.end().catch(()=>{});}
  if(started)run(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
