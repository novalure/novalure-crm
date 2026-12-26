import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// Existing synthetic cluster only; installs current policy stages in a
// transaction, emits catalog metadata only, then rolls everything back.
const require=createRequire(import.meta.url), {Client}=require('pg');
const ctl=require('@embedded-postgres/windows-x64').pg_ctl;
const directory=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO');
const command=args=>execFileSync(ctl,args,{stdio:'ignore',windowsHide:true});
const stage=name=>readFile(`migrations/staged/studio_secretariat_booking_${name}.sql`,'utf8');
let started=false,client;
try {
 command(['-D',directory,'-l',path.join(directory,'postgres.log'),'-o','-h 127.0.0.1 -p 15439','-t','15','-w','start']);started=true;
 client=new Client({host:'127.0.0.1',port:15439,user:'qa_admin',database:'neondb',connectionTimeoutMillis:4000});await client.connect();
 await client.query('begin');
 // The retained fixture predates this column. Reproduce the current staged
 // schema only in this rolled-back transaction, as in the other focused tests.
 const revision=(await client.query("select exists(select 1 from pg_attribute where attrelid='public.crm_secretariat_booking_pilot_grants'::regclass and attname='publication_revision' and not attisdropped) present")).rows[0].present;
 if(!revision)await client.query('alter table public.crm_secretariat_booking_pilot_grants add column publication_revision bigint not null default 1 check(publication_revision between 1 and 9007199254740991)');
 await client.query('set session authorization neondb_owner');
 await client.query(await stage('session_hash_acl'));await client.query(await stage('claim_hash_acl'));
 await client.query(await stage('executor_read_policies'));
 const policies=(await client.query(`select polname,polcmd,polpermissive,polroles::text roles,
   encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') qual_hash,
   pg_get_expr(polwithcheck,polrelid) check_expr from pg_policy where polrelid='public.contacts'::regclass
   and polname in ('secretariat_executor_read','secretariat_executor_lock') order by polname`)).rows;
 assert.equal(policies.length,2);
 const columns=(await client.query(`select a.attname,
   has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'SELECT') can_select,
   has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'UPDATE') can_update
   from pg_attribute a where a.attrelid='public.contacts'::regclass and a.attnum>0 and not a.attisdropped
   and (has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'SELECT')
     or has_column_privilege('crm_website_sales_metadata_owner','public.contacts',a.attname,'UPDATE')) order by a.attname`)).rows;
 console.log(JSON.stringify({policies,columns}));await client.query('rollback');
} finally {
 if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
 if(started)command(['-D',directory,'-m','fast','-t','15','-w','stop']);
}
