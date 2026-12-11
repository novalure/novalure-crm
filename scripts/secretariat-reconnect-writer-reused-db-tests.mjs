import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {bookingReconnectAttestationBytes,bookingReconnectAttestationMacInput} from '../src/lib/booking/secretariat-booking-reconnect-attestation-contract.ts';
import {digestSecretariatBookingReconnectWrite} from '../src/lib/booking/secretariat-booking-reconnect-write-digest.ts';

// Run with --conditions=react-server --import tsx. Existing synthetic cluster,
// synthetic credentials only, all DDL/rows/temporary grants rolled back.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const stage=name=>readFile(`migrations/staged/studio_secretariat_booking_${name}.sql`,'utf8');
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
let started=false,client,concurrent;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 const options={host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000};
 client=new Client(options);concurrent=new Client(options);await client.connect();await concurrent.connect();
 const fixture=(await client.query(`select c.workspace_id,c.user_id,c.id,c.revision,c.account_id old_account,c.encrypted_tokens old_cipher,u.auth_identity_id identity_id
  from public.booking_calendar_connections c join public.workspace_users u on u.id=c.user_id and u.workspace_id=c.workspace_id
  join public.auth_identities i on i.id=u.auth_identity_id join public.workspaces w on w.id=u.workspace_id
  join public.workspace_module_settings m on m.workspace_id=u.workspace_id and m.module_key='calendar'
  where c.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and c.provider='microsoft'
   and u.status='active' and u.role in('owner','admin','agent') and u.product_role='platform_admin'
   and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null and w.operating_model='novalure_internal' and m.enabled
   and not exists(select 1 from public.booking_reservations r where r.workspace_id=c.workspace_id and r.organizer_id=c.user_id and r.connection_id=c.id
    and (r.state in('processing','uncertain') or (r.state='held' and r.expires_at>clock_timestamp())
     or (r.blocked_ends_at>clock_timestamp() and (r.state='confirmed' or (r.state='conflict' and r.provider_event_id is not null))))) limit 1`)).rows[0];
 assert.ok(fixture,'synthetic human Microsoft connection without active reservation required');
 const activation=(await client.query('select database_project,database_branch from public.crm_studio_source_activation')).rows[0];assert.ok(activation);
 const keyId=randomUUID(),stateHash=hash(),nonceHash=hash(),sessionId=randomUUID(),oldIdentity=randomUUID(),secret=randomBytes(32);
 const oldRevision=Number(fixture.revision);assert.ok(Number.isSafeInteger(oldRevision)&&oldRevision>0);
 const auditBefore=(await client.query(`select count(*)::int n from public.audit_logs where workspace_id=$1 and actor_user_id=$2
  and action='booking.calendar.connected' and entity_id=$3`,[fixture.workspace_id,fixture.user_id,fixture.id])).rows[0].n;
 await client.query('begin');
 await client.query('create role crm_booking_reconnect_attestation_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 for(const role of ['crm_booking_reconnect_attestation_owner','crm_booking_reconnect_writer_owner'])
  await client.query(`grant ${role} to neondb_owner with admin false,inherit false,set true`);
 await client.query(`insert into public.auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
  values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '10 minutes')`,[sessionId,hash(),fixture.identity_id,fixture.user_id,fixture.workspace_id]);
 await client.query(`insert into public.booking_oauth_authorization_states(state_hash,nonce_hash,provider,workspace_id,user_id,return_to,code_verifier_encrypted,expires_at)
  values($1,$2,'microsoft',$3,$4,'/booking','synthetic-verifier',clock_timestamp()+interval '10 minutes')`,[stateHash,nonceHash,fixture.workspace_id,fixture.user_id]);
 await client.query('set session authorization neondb_owner');
 await client.query(await stage('reconnect_mac_prepare'));await client.query('set local role crm_booking_reconnect_attestation_owner');
 await client.query(await stage('reconnect_mac_registry'));
 await client.query(`insert into public.crm_booking_reconnect_attestation_keys(id,workspace_id,actor_user_id,purpose,secret,not_before,expires_at)
  values($1,$2,$3,'booking-microsoft-reconnect-attestation-v1',$4,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,
  [keyId,fixture.workspace_id,fixture.user_id,secret]);
 await client.query('reset role');await client.query(await stage('reconnect_mac_finalize'));
 await client.query('grant crm_website_sales_service_identity_owner to neondb_owner with admin false,inherit false,set true granted by current_user');
 await client.query(await stage('microsoft_identity_prepare'));await client.query('set local role crm_website_sales_service_identity_owner');
 const registry=await stage('microsoft_identity_registry'),registryStop="raise exception 'SECRETARIAT_MS_IDENTITY_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(registry.split(registryStop).length,2);await client.query(registry.replace(registryStop,'null;'));
 await client.query(`insert into public.crm_secretariat_booking_microsoft_identities
  (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
  values($1,$2,$3,$4,$5,'booking-microsoft-oidc-v1',$6,$7,'synthetic-old-subject')`,
  [oldIdentity,fixture.workspace_id,fixture.user_id,fixture.id,oldRevision,randomUUID(),randomUUID()]);
 await client.query(await stage('reconnect_identity_rights'));
 await client.query('reset role');await client.query(await stage('microsoft_identity_finalize'));
 await client.query(await stage('reconnect_personal_gate'));await client.query(await stage('reconnect_reservation_read'));
 await client.query(await stage('reconnect_state_rights'));await client.query(await stage('reconnect_connection_rights'));await client.query(await stage('reconnect_audit_rights'));
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');await client.query('set local role crm_booking_reconnect_writer_owner');
 await client.query(await stage('reconnect_attestation_check'));await client.query(await stage('reconnect_write_digest'));
 const writer=await stage('reconnect_writer'),stop="raise exception 'BOOKING_RECONNECT_WRITER_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(writer.split(stop).length,2);await client.query(writer.replace(stop,'null;'));
 await client.query('grant execute on function public.crm_booking_reconnect_write(bytea,bytea,jsonb) to novalure_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('neon.project_id',$3,true),set_config('neon.branch_id',$4,true)",
  [fixture.workspace_id,fixture.user_id,activation.database_project,activation.database_branch]);
 const accountId=randomUUID(),issuedAt=Math.floor(Date.now()/1000)-1;
 const write={workspaceId:fixture.workspace_id,userId:fixture.user_id,connectionId:fixture.id,provider:'microsoft',status:'connected',
  accountId,accountLabel:'synthetic@example.invalid',encryptedTokens:'synthetic-ciphertext',expiresAt:new Date(Date.now()+300000).toISOString(),
  scopes:['openid'],calendars:[],writeCalendarId:null,conflictCalendarIds:[],errorCode:null,revision:oldRevision+1};
 const attestation={action:'reconnect',keyId,workspaceId:fixture.workspace_id,userId:fixture.user_id,authSessionId:sessionId,connectionId:fixture.id,
  expectedRevision:oldRevision,newRevision:oldRevision+1,tenantId:randomUUID(),objectId:accountId,subject:'synthetic-subject',accountId,
  stateHash,nonceHash,writePayloadHash:digestSecretariatBookingReconnectWrite(write),targetProject:activation.database_project,targetBranch:activation.database_branch,
  issuedAt,expiresAt:issuedAt+55};
 const payload=Buffer.from(bookingReconnectAttestationBytes(attestation),'utf8');
 const mac=createHmac('sha256',secret).update(bookingReconnectAttestationMacInput(attestation),'utf8').digest();
 const call=async(p=payload,m=mac,row=write)=>(await client.query('select public.crm_booking_reconnect_write($1,$2,$3::jsonb) result',[p,m,JSON.stringify(row)])).rows[0].result;
 const denied=async(fn)=>{await client.query('savepoint writer_denied');await assert.rejects(fn,e=>e.code==='42501');await client.query('rollback to savepoint writer_denied');};
 await denied(()=>call(payload,randomBytes(32)));await denied(()=>call(payload,mac,{...write,accountLabel:'different-synthetic'}));
 await client.query('savepoint wrong_target');await client.query("select set_config('neon.branch_id','other_synthetic_branch',true)");await denied(()=>call());await client.query('rollback to savepoint wrong_target');
 await client.query('savepoint wrong_actor');await client.query("select set_config('app.actor_id',$1,true)",[randomUUID()]);await denied(()=>call());await client.query('rollback to savepoint wrong_actor');
 await client.query('savepoint active_booking');await client.query('reset session authorization');
 await client.query(`insert into public.booking_reservations(id,workspace_id,organizer_id,provider,kind,connection_id,connection_revision,calendar_id,title,
  starts_at,ends_at,blocked_starts_at,blocked_ends_at,state,expires_at,rules,request_hash,idempotency_key)
  values($1,$2,$3,'microsoft','teams',$4,$5,'synthetic-calendar','synthetic',statement_timestamp()+interval '1 hour',
  statement_timestamp()+interval '2 hours',statement_timestamp()+interval '1 hour',statement_timestamp()+interval '2 hours','held',
  statement_timestamp()+interval '10 minutes','{}'::jsonb,'synthetic-hash',$6)`,
  [randomUUID(),fixture.workspace_id,fixture.user_id,fixture.id,oldRevision,randomUUID()]);
 await client.query('set session authorization novalure_app');await denied(()=>call());await client.query('rollback to savepoint active_booking');
 await client.query('savepoint already_revoked');await client.query('reset session authorization');
 await client.query('set session authorization neondb_owner');await client.query('set local role crm_website_sales_service_identity_owner');
 await client.query('insert into public.crm_secretariat_booking_microsoft_identity_revocations(identity_id) values($1)',[oldIdentity]);
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 assert.equal(await call(),'CREATED','already-revoked old identity must not block reconnect');
 await client.query('rollback to savepoint already_revoked');
 // A separate connection really holds the shared Booking protocol's actor
 // advisory lock. This does not claim two committed writer transactions.
 await client.query('savepoint booking_lock_expiry');
 const shortIssued=Math.floor(Date.now()/1000)-1,shortExpiry=shortIssued+4;
 const shortAttestation={...attestation,issuedAt:shortIssued,expiresAt:shortExpiry};
 const shortPayload=Buffer.from(bookingReconnectAttestationBytes(shortAttestation),'utf8');
 const shortMac=createHmac('sha256',secret).update(bookingReconnectAttestationMacInput(shortAttestation),'utf8').digest();
 const pid=(await client.query('select pg_backend_pid() pid')).rows[0].pid;
 await concurrent.query('begin');
 await concurrent.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${fixture.workspace_id}:${fixture.user_id}`]);
 const waiting=call(shortPayload,shortMac).then(()=>null,error=>error);
 let actuallyWaited=false;
 for(let n=0;n<40&&!actuallyWaited;n++) {
  actuallyWaited=(await concurrent.query("select wait_event_type='Lock' and wait_event='advisory' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting===true;
  if(!actuallyWaited)await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.equal(actuallyWaited,true,'writer must actually wait on the shared Booking protocol lock');
 await new Promise(resolve=>setTimeout(resolve,Math.max(0,shortExpiry*1000-Date.now()+250)));
 await concurrent.query('rollback');const waitError=await waiting;
 assert.equal(waitError?.code,'42501','expired attestation after Booking lock must be denied');
 await client.query('rollback to savepoint booking_lock_expiry');
 const result=await call();assert.equal(result,'CREATED');await denied(()=>call());
 await client.query('reset session authorization');
 const after=(await client.query(`select c.revision,
  (select count(*)::int from public.crm_secretariat_booking_microsoft_identities i where i.connection_id=c.id and i.connection_revision=c.revision) identities,
  (select count(*)::int from public.crm_secretariat_booking_microsoft_identity_revocations r where r.identity_id=$3) revoked,
  (select count(*)::int from public.crm_secretariat_booking_microsoft_attestations a where a.state_hash=$2) receipts,
  (select count(*)::int from public.booking_oauth_authorization_states s where s.state_hash=$2 and s.consumed_at is not null) consumed,
  (select count(*)::int from public.audit_logs a where a.workspace_id=c.workspace_id and a.actor_user_id=c.user_id and a.action='booking.calendar.connected' and a.entity_id=c.id) audits
  from public.booking_calendar_connections c where c.id=$1`,[fixture.id,stateHash,oldIdentity])).rows[0];
 assert.deepEqual({revision:Number(after.revision),identities:after.identities,revoked:after.revoked,receipts:after.receipts,consumed:after.consumed,audits:after.audits},
  {revision:oldRevision+1,identities:1,revoked:1,receipts:1,consumed:1,audits:auditBefore+1});
 // Rewind the synthetic Connection row and try to reuse an older revision
 // with a fresh, otherwise valid synthetic State and attestation.
 await client.query('savepoint revision_rewind');
 const nextState=hash(),nextNonce=hash();
 await client.query(`insert into public.booking_oauth_authorization_states(state_hash,nonce_hash,provider,workspace_id,user_id,return_to,code_verifier_encrypted,expires_at)
  values($1,$2,'microsoft',$3,$4,'/booking','synthetic-verifier',clock_timestamp()+interval '10 minutes')`,[nextState,nextNonce,fixture.workspace_id,fixture.user_id]);
 await client.query('update public.booking_calendar_connections set revision=$2,account_id=$3,encrypted_tokens=$4 where id=$1',
  [fixture.id,oldRevision,fixture.old_account,fixture.old_cipher]);
 await client.query('set session authorization novalure_app');
 const rewindAttestation={...attestation,stateHash:nextState,nonceHash:nextNonce};
 const rewindPayload=Buffer.from(bookingReconnectAttestationBytes(rewindAttestation),'utf8');
 const rewindMac=createHmac('sha256',secret).update(bookingReconnectAttestationMacInput(rewindAttestation),'utf8').digest();
 await denied(()=>call(rewindPayload,rewindMac,write));await client.query('rollback to savepoint revision_rewind');
 await client.query('rollback');
 console.log('PASS: synthetic reconnect writer, old identity revocation, audit and bounded denials; rollback');
} finally {
 if(concurrent){try{await concurrent.query('rollback');}catch{}await concurrent.end().catch(()=>{});}
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
