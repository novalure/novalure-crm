import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only. No DATABASE_URL, real credentials,
// Microsoft calls, new database, persistent rights or permanent rows.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const stage=name=>readFile(`migrations/staged/studio_secretariat_booking_microsoft_identity_${name}.sql`,'utf8');
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 const fixture=(await client.query('select workspace_id,user_id,id,revision from public.booking_calendar_connections limit 1')).rows[0];
 assert.ok(fixture,'existing synthetic connection required');
 const registrySource=await stage('registry'),stop="raise exception 'SECRETARIAT_MS_IDENTITY_NOT_QUALIFIED' using errcode='42501';";
 assert.equal(registrySource.split(stop).length,2);
 const registryFixture=registrySource.replace(stop,'null;');
 await client.query('begin');
 for(const transitive of [false,true]) {
   await client.query('savepoint registry_identity_member');
   await client.query('create role synthetic_ms_identity_member nologin noinherit');
   if(transitive) {
     await client.query('create role synthetic_ms_identity_intermediate nologin noinherit');
     await client.query('grant crm_website_sales_service_identity_owner to synthetic_ms_identity_intermediate with inherit false,set true');
     await client.query('grant synthetic_ms_identity_intermediate to synthetic_ms_identity_member with inherit false,set true');
   } else await client.query('grant crm_website_sales_service_identity_owner to synthetic_ms_identity_member with inherit false,set true');
   await client.query('set session authorization neondb_owner');
   await assert.rejects(client.query(await stage('prepare')),e=>e.code==='42501'&&e.message==='SECRETARIAT_MS_IDENTITY_PREPARE_DENIED');
   await client.query('rollback to savepoint registry_identity_member');
 }
 for(const systemRole of ['pg_read_all_data','pg_write_all_data']) {
   await client.query('savepoint registry_system_role');
   await client.query('create role synthetic_ms_identity_probe nologin noinherit');
   await client.query(`grant ${systemRole} to synthetic_ms_identity_probe with inherit false,set true`);
   await client.query('set session authorization neondb_owner');
   await client.query('grant crm_website_sales_service_identity_owner to neondb_owner with admin false,inherit false,set true granted by current_user');
   await client.query(await stage('prepare'));await client.query('set local role crm_website_sales_service_identity_owner');
   await assert.rejects(client.query(registryFixture),e=>e.code==='42501'&&e.message==='SECRETARIAT_MS_IDENTITY_ACL_DENIED');
   await client.query('rollback to savepoint registry_system_role');
 }
 await client.query('set session authorization neondb_owner');
 await client.query('grant crm_website_sales_service_identity_owner to neondb_owner with admin false,inherit false,set true granted by current_user');
 await client.query(await stage('prepare'));
 await client.query('set local role crm_website_sales_service_identity_owner');
 await client.query(registryFixture);
 const binding=randomUUID();
 await client.query(`insert into public.crm_secretariat_booking_microsoft_identities
   (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
   values($1,$2,$3,$4,$5,'booking-microsoft-oidc-v1',$6,$7,'synthetic-subject')`,
   [binding,fixture.workspace_id,fixture.user_id,fixture.id,fixture.revision,randomUUID(),randomUUID()]);
 const denied=async(fn,code)=>{await client.query('savepoint registry_denied');await assert.rejects(fn,e=>e.code===code);await client.query('rollback to savepoint registry_denied');};
 await denied(()=>client.query('update public.crm_secretariat_booking_microsoft_identities set subject=$2 where id=$1',[binding,'different']), '42501');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_microsoft_identities where id=$1',[binding]), '42501');
 await denied(()=>client.query('truncate public.crm_secretariat_booking_microsoft_identities,public.crm_secretariat_booking_microsoft_identity_revocations,public.crm_secretariat_booking_microsoft_attestations'), '42501');
 await denied(()=>client.query(`insert into public.crm_secretariat_booking_microsoft_identities
   (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
   values($1,$2,$3,$4,$5,'booking-microsoft-oidc-v1',$6,$7,'synthetic-subject')`,
   [randomUUID(),fixture.workspace_id,fixture.user_id,fixture.id,fixture.revision,randomUUID(),randomUUID()]), '23505');
 await denied(()=>client.query(`insert into public.crm_secretariat_booking_microsoft_identities
   (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
   values($1,$2,$3,$4,$5,'booking-microsoft-oidc-v1',$6,$7,'synthetic-subject')`,
   [randomUUID(),randomUUID(),fixture.user_id,fixture.id,Number(fixture.revision)+1,randomUUID(),randomUUID()]), '23503');
 await client.query('insert into public.crm_secretariat_booking_microsoft_identity_revocations(identity_id) values($1)',[binding]);
 await denied(()=>client.query('update public.crm_secretariat_booking_microsoft_identity_revocations set revoked_at=clock_timestamp() where identity_id=$1',[binding]), '42501');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_microsoft_identity_revocations where identity_id=$1',[binding]), '42501');
 await denied(()=>client.query('truncate public.crm_secretariat_booking_microsoft_identity_revocations'), '42501');
 const digest=()=>randomBytes(32).toString('hex'),attestation=randomUUID(),stateHash=digest(),nonceHash=digest();
 const insertAttestation=async(id,state,nonce,identity=binding,seconds=59)=>client.query(`insert into public.crm_secretariat_booking_microsoft_attestations
   (id,identity_id,attestation_key_id,state_hash,nonce_hash,attestation_hash,ciphertext_hash,write_payload_hash,target_project,target_branch,issued_at,expires_at)
   values($1,$2,$3,$4,$5,$6,$7,$8,'synthetic-project','synthetic-branch',clock_timestamp(),clock_timestamp()+($9::int*interval '1 second'))`,
   [id,identity,randomUUID(),state,nonce,digest(),digest(),digest(),seconds]);
 await insertAttestation(attestation,stateHash,nonceHash);
 await denied(()=>insertAttestation(randomUUID(),stateHash,digest()),'23505');
 await denied(()=>insertAttestation(randomUUID(),digest(),nonceHash),'23505');
 await denied(()=>insertAttestation(randomUUID(),digest(),digest(),randomUUID()),'23503');
 await denied(()=>insertAttestation(randomUUID(),digest(),digest(),binding,61),'23514');
 await denied(()=>client.query('update public.crm_secretariat_booking_microsoft_attestations set target_branch=$2 where id=$1',[attestation,'other-synthetic-branch']),'42501');
 await denied(()=>client.query('delete from public.crm_secretariat_booking_microsoft_attestations where id=$1',[attestation]),'42501');
 await denied(()=>client.query('truncate public.crm_secretariat_booking_microsoft_attestations'),'42501');
 await client.query('reset role');await client.query(await stage('finalize'));
 const profile=(await client.query(`select c.relname,c.relrowsecurity,c.relforcerowsecurity,
   has_table_privilege('novalure_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') app_access,
   has_table_privilege('novalure_tenant_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') tenant_table_access,
   has_any_column_privilege('novalure_tenant_app',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') tenant_access,
   has_table_privilege('novalure_secretariat_booking_executor',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') executor_table_access,
   has_any_column_privilege('novalure_secretariat_booking_executor',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') executor_access
   from pg_class c where c.oid in ('public.crm_secretariat_booking_microsoft_identities'::regclass,'public.crm_secretariat_booking_microsoft_identity_revocations'::regclass,'public.crm_secretariat_booking_microsoft_attestations'::regclass)`)).rows;
 assert.equal(profile.length,3);for(const row of profile)assert.ok(row.relrowsecurity&&row.relforcerowsecurity&&!row.app_access&&!row.tenant_table_access&&!row.tenant_access&&!row.executor_table_access&&!row.executor_access);
 const leases=(await client.query(`select has_schema_privilege('crm_website_sales_service_identity_owner','public','CREATE') schema_create,
   has_column_privilege('crm_website_sales_service_identity_owner','public.booking_calendar_connections','id','REFERENCES') connection_references`)).rows[0];
 assert.deepEqual(leases,{schema_create:false,connection_references:false});
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await denied(()=>client.query('select 1 from public.crm_secretariat_booking_microsoft_identities limit 1'),'42501');
 await denied(()=>client.query(`insert into public.crm_secretariat_booking_microsoft_identities
   (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
   values($1,$2,$3,$4,$5,'booking-microsoft-oidc-v1',$6,$7,'synthetic-subject')`,
   [randomUUID(),fixture.workspace_id,fixture.user_id,fixture.id,Number(fixture.revision)+1,randomUUID(),randomUUID()]),'42501');
 await client.query('reset session authorization');
 for(const role of ['novalure_tenant_app','novalure_secretariat_booking_executor']) {
   await client.query(`set session authorization ${role}`);
   await denied(()=>client.query('select 1 from public.crm_secretariat_booking_microsoft_identities limit 1'),'42501');
   await client.query('reset session authorization');
 }
 await client.query('rollback');
 assert.equal((await client.query("select to_regclass('public.crm_secretariat_booking_microsoft_identities') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic Microsoft identity registry installation, append-only constraints, RLS/ACL and lease rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
