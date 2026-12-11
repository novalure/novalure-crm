import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {digestSecretariatBookingReconnectWrite} from '../src/lib/booking/secretariat-booking-reconnect-write-digest.ts';

// Run with node --conditions=react-server --import tsx. Existing synthetic
// cluster only. The key is ephemeral, generated locally, never printed, and
// all objects/privileges/data are rolled back.
const require=createRequire(import.meta.url),{Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const stage=name=>readFile(`migrations/staged/studio_secretariat_booking_reconnect_mac_${name}.sql`,'utf8');
const clientOptions={host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000};
let started=false,client,concurrent;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client(clientOptions);concurrent=new Client(clientOptions);await client.connect();await concurrent.connect();
 const fixture=(await client.query('select workspace_id,user_id from public.booking_calendar_connections limit 1')).rows[0];assert.ok(fixture);
 const key=randomUUID(),expiredKey=randomUUID(),secret=randomBytes(32),payload=Buffer.from('{"synthetic":true}','utf8');
 const mac=createHmac('sha256',secret).update('booking-microsoft-reconnect-attestation-v1.').update(payload).digest();
 const vector=JSON.parse(await readFile('scripts/fixtures/secretariat-booking-reconnect-mac-v1.json','utf8'));
 const vectorKey=JSON.parse(vector.payload).keyId,vectorSecret=Buffer.from(vector.keyHex,'hex'),vectorPayload=Buffer.from(vector.payload,'utf8'),vectorMac=Buffer.from(vector.macHex,'hex');
 assert.deepEqual(createHmac('sha256',vectorSecret).update('booking-microsoft-reconnect-attestation-v1.').update(vectorPayload).digest(),vectorMac);
 await client.query('begin');
 await client.query('create role crm_booking_reconnect_attestation_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('create role crm_booking_reconnect_writer_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication');
 await client.query('grant crm_booking_reconnect_attestation_owner to neondb_owner with admin false,inherit false,set true');
 await client.query('grant crm_booking_reconnect_writer_owner to neondb_owner with admin false,inherit false,set true');
 for(const ownerRole of ['crm_booking_reconnect_attestation_owner','crm_booking_reconnect_writer_owner']) {
   await client.query('savepoint mac_owner_member');
   await client.query('create role synthetic_reconnect_owner_probe nologin noinherit');
   await client.query(`grant ${ownerRole} to synthetic_reconnect_owner_probe with inherit false,set true`);
   await client.query('set session authorization neondb_owner');
   await assert.rejects(client.query(await stage('prepare')),e=>e.code==='42501'&&e.message==='BOOKING_RECONNECT_MAC_PREPARE_DENIED');
   await client.query('rollback to savepoint mac_owner_member');
 }
 for(const systemRole of ['pg_read_all_data','pg_write_all_data']) {
   await client.query('savepoint mac_system_member');
   await client.query('create role synthetic_reconnect_system_probe nologin noinherit');
   await client.query(`grant ${systemRole} to synthetic_reconnect_system_probe with inherit false,set true`);
   await client.query('set session authorization neondb_owner');await client.query(await stage('prepare'));
   await client.query('set local role crm_booking_reconnect_attestation_owner');
   await assert.rejects(client.query(await stage('registry')),e=>e.code==='42501'&&e.message==='BOOKING_RECONNECT_MAC_ACL_DENIED');
   await client.query('rollback to savepoint mac_system_member');
 }
 await client.query('set session authorization neondb_owner');
 await client.query(await stage('prepare'));await client.query('set local role crm_booking_reconnect_attestation_owner');
 await client.query(await stage('registry'));
 const verifierProfile=(await client.query(`select encode(public.digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') body_hash,
   p.proconfig,p.provolatile,p.proparallel,p.prosecdef,p.proisstrict,pg_get_function_identity_arguments(p.oid) args,l.lanname
   from pg_proc p join pg_language l on l.oid=p.prolang where p.oid='public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)'::regprocedure`)).rows[0];
 console.log('synthetic MAC verifier catalog:',JSON.stringify(verifierProfile));
 await client.query(`insert into public.crm_booking_reconnect_attestation_keys(id,workspace_id,actor_user_id,purpose,secret,not_before,expires_at)
   values($1,$2,$3,'booking-microsoft-reconnect-attestation-v1',$4,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes'),
   ($5,$2,$3,'booking-microsoft-reconnect-attestation-v1',$4,clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '1 minute'),
   ($6,$2,$3,'booking-microsoft-reconnect-attestation-v1',$7,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '5 minutes')`,
   [key,fixture.workspace_id,fixture.user_id,secret,expiredKey,vectorKey,vectorSecret]);
 await client.query('reset role');await client.query(await stage('finalize'));
 await client.query('grant create on schema public to crm_booking_reconnect_writer_owner');
 await client.query('set local role crm_booking_reconnect_writer_owner');
 const checkStage=await readFile('migrations/staged/studio_secretariat_booking_reconnect_attestation_check.sql','utf8');
 for(const tamper of [
   "alter function public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea) stable",
   "grant execute on function public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea) to public",
   `create or replace function public.crm_booking_reconnect_verify_mac(p_key uuid,p_workspace uuid,p_actor uuid,p_payload bytea,p_mac bytea)
      returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fixture$ begin return true;end $fixture$`,
 ]) {
   await client.query('savepoint tampered_verifier');await client.query('reset role');
   await client.query('grant create on schema public to crm_booking_reconnect_attestation_owner');
   await client.query('set local role crm_booking_reconnect_attestation_owner');
   await client.query(tamper);await client.query('reset role');
   await client.query('revoke create on schema public from crm_booking_reconnect_attestation_owner');
   await client.query('set local role crm_booking_reconnect_writer_owner');
   await assert.rejects(client.query(checkStage),e=>e.code==='42501'&&e.message==='BOOKING_RECONNECT_CHECK_INSTALLER_DENIED');
   await client.query('rollback to savepoint tampered_verifier');
 }
 await client.query(checkStage);
 await client.query(await readFile('migrations/staged/studio_secretariat_booking_reconnect_write_digest.sql','utf8'));
 await client.query(`create function public.synthetic_test_reconnect_mac(p_key uuid,p_workspace uuid,p_actor uuid,p_payload bytea,p_mac bytea)
   returns boolean language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select public.crm_booking_reconnect_verify_mac(p_key,p_workspace,p_actor,p_payload,p_mac) $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_mac(uuid,uuid,uuid,bytea,bytea) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_mac(uuid,uuid,uuid,bytea,bytea) to novalure_app');
 await client.query(`create function public.synthetic_test_reconnect_check(p_payload bytea,p_mac bytea)
   returns boolean language sql volatile security definer set search_path=pg_catalog,public
   as $fixture$ select public.crm_booking_reconnect_check_attestation(p_payload,p_mac) $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_check(bytea,bytea) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_check(bytea,bytea) to novalure_app');
 await client.query(`create function public.synthetic_test_reconnect_digest(p jsonb) returns text
   language sql immutable security definer set search_path=pg_catalog,public
   as $fixture$ select public.crm_booking_reconnect_write_digest(p) $fixture$`);
 await client.query('revoke all on function public.synthetic_test_reconnect_digest(jsonb) from public');
 await client.query('grant execute on function public.synthetic_test_reconnect_digest(jsonb) to novalure_app');
 await client.query('reset role');await client.query('revoke create on schema public from crm_booking_reconnect_writer_owner');
 const access=(await client.query(`select has_table_privilege('novalure_app','public.crm_booking_reconnect_attestation_keys','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') app_table,
   has_table_privilege('crm_website_sales_service_identity_owner','public.crm_booking_reconnect_attestation_keys','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') identity_table,
   has_table_privilege('crm_booking_reconnect_writer_owner','public.crm_booking_reconnect_attestation_keys','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') writer_table,
   has_function_privilege('novalure_app','public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE') app_verify,
   has_function_privilege('crm_website_sales_service_identity_owner','public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE') identity_verify,
   has_function_privilege('crm_booking_reconnect_writer_owner','public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE') writer_verify,
   has_schema_privilege('crm_booking_reconnect_attestation_owner','public','CREATE') mac_create`)).rows[0];
 assert.deepEqual(access,{app_table:false,identity_table:false,writer_table:false,app_verify:false,identity_verify:false,writer_verify:true,mac_create:false});
 await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 await client.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[fixture.workspace_id,fixture.user_id]);
 const verify=async(k=key,w=fixture.workspace_id,a=fixture.user_id,p=payload,m=mac)=>(await client.query('select public.synthetic_test_reconnect_mac($1,$2,$3,$4,$5) ok',[k,w,a,p,m])).rows[0].ok;
 assert.equal(await verify(),true);assert.equal(await verify(key,fixture.workspace_id,fixture.user_id,payload,randomBytes(32)),false);
 assert.equal(await verify(vectorKey,fixture.workspace_id,fixture.user_id,vectorPayload,vectorMac),true,'public synthetic Node/SQL MAC vector');
 assert.equal(await verify(key,fixture.workspace_id,fixture.user_id,Buffer.from('different'),mac),false);
 assert.equal(await verify(key,randomUUID()),false);assert.equal(await verify(key,fixture.workspace_id,randomUUID()),false);
 assert.equal(await verify(expiredKey),false);
 const issuedAt=Math.floor(Date.now()/1000)-1;
 const attestation={action:'reconnect',keyId:key,workspaceId:fixture.workspace_id,userId:fixture.user_id,
   authSessionId:randomUUID(),connectionId:randomUUID(),expectedRevision:1,newRevision:2,tenantId:randomUUID(),objectId:randomUUID(),
   subject:'synthetic-subject',accountId:'',stateHash:randomBytes(32).toString('hex'),nonceHash:randomBytes(32).toString('hex'),
   writePayloadHash:randomBytes(32).toString('hex'),targetProject:'synthetic_project',targetBranch:'synthetic_branch',issuedAt,expiresAt:issuedAt+55};
 attestation.accountId=attestation.objectId;
 const encoded=JSON.stringify(attestation),sign=text=>createHmac('sha256',secret).update('booking-microsoft-reconnect-attestation-v1.').update(text,'utf8').digest();
 const check=async(text,signature=sign(text))=>(await client.query('select public.synthetic_test_reconnect_check($1,$2) ok',[Buffer.from(text,'utf8'),signature])).rows[0].ok;
 assert.equal(await check(encoded),true,'canonical, in-window synthetic attestation');
 assert.equal(await check(encoded,randomBytes(32)),false,'wrong MAC');
 for(const invalid of ['null','[]',encoded.replace('"action":"reconnect"','"action":"reconnect","action":"reconnect"'),
   JSON.stringify({...attestation,action:undefined,extra:'reconnect'}),
   JSON.stringify({...attestation,expiresAt:issuedAt+61}),JSON.stringify({...attestation,newRevision:1}),
   JSON.stringify({...attestation,accountId:randomUUID()}),JSON.stringify({keyId:attestation.keyId,...attestation})])
   assert.equal(await check(invalid),false,'invalid synthetic attestation must fail closed');
 const writeVector=JSON.parse(await readFile('scripts/fixtures/secretariat-booking-reconnect-write-v1.json','utf8'));
 const sqlDigest=async(value)=>(await client.query('select public.synthetic_test_reconnect_digest($1::jsonb) digest',[JSON.stringify(value)])).rows[0].digest;
 assert.equal(digestSecretariatBookingReconnectWrite(writeVector.write),writeVector.digest);
 assert.equal(await sqlDigest(writeVector.write),writeVector.digest,'public synthetic Unicode Node/SQL write vector');
 const variants=[{...writeVector.write,writeCalendarId:null},{...writeVector.write,errorCode:''},
   {...writeVector.write,scopes:[...writeVector.write.scopes].reverse()},
   {...writeVector.write,accountId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},
   {...writeVector.write,accountId:'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'}];
 for(const variant of variants)assert.equal(await sqlDigest(variant),digestSecretariatBookingReconnectWrite(variant),'write digest variants must match Node');
 const oversized={...writeVector.write,calendars:Array.from({length:590},()=>({...writeVector.write.calendars[0],name:'x'.repeat(1800)}))};
 assert.throws(()=>digestSecretariatBookingReconnectWrite(oversized),/SECRETARIAT_RECONNECT_WRITE_INVALID/);
 assert.equal(await sqlDigest(oversized),null,'over 1 MiB frame must fail closed');
 await client.query('reset session authorization');await client.query('set session authorization neondb_owner');await client.query('set local role crm_booking_reconnect_attestation_owner');
 await client.query('update public.crm_booking_reconnect_attestation_keys set revoked_at=clock_timestamp() where id=$1',[key]);
 await client.query('reset role');await client.query('reset session authorization');await client.query('set session authorization novalure_app');
 assert.equal(await verify(),false,'revoked key must fail');
 await client.query('reset session authorization');await client.query('rollback');
 assert.equal((await client.query("select to_regclass('public.crm_booking_reconnect_attestation_keys') is null missing")).rows[0].missing,true);
 assert.equal((await client.query("select to_regrole('crm_booking_reconnect_attestation_owner') is null missing")).rows[0].missing,true);
 assert.equal((await client.query("select to_regrole('crm_booking_reconnect_writer_owner') is null missing")).rows[0].missing,true);
 console.log('PASS: synthetic MAC/attestation, Node-SQL write digest, ACL and rollback');
} finally {
 if(concurrent){try{await concurrent.query('rollback');}catch{}await concurrent.end().catch(()=>{});}
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
