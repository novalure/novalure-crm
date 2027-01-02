// Private DBA process only. Caller owns the already authenticated direct sessions.
// No SQL from requests, no credential fallback or automatic retries.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const sql = name => readFileSync(new URL('../migrations/staged/bd_sales_'+name+'.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
function requireOk(ok){if(!ok)throw Error('PAIR_INSTALL_HOLD')}
function once(s,from,to){requireOk(s.split(from).length===2);return s.replace(from,()=>to)}
const roles=['bd_sales_mandate_lock_owner','bd_sales_private_owner','bd_sales_pair_owner','bd_sales_registrar','bd_sales_register_transport','bd_sales_observer','crm_autonomous_metadata_owner'];

const [lock,meta,pair,,,,registry]=roles;
const enter=r=>'grant '+r+' to neondb_owner with set true, inherit false, admin false granted by neondb_owner;\n';
const leave=r=>'revoke '+r+' from neondb_owner granted by neondb_owner restrict;\n';
const as=r=>'reset role;set local role '+r+';\n';

const after=`
reset role;
revoke create on schema public from bd_sales_mandate_lock_owner restrict;
set local role bd_sales_private_owner;
revoke create on schema bd_sales_private from bd_sales_mandate_lock_owner,bd_sales_pair_owner restrict;
grant select on bd_sales_private.actor_mandate to bd_sales_registrar,bd_sales_observer,bd_sales_pair_owner;
grant insert(authority_reference,original_digest,workspace_id,project_id,owner_actor,valid_until,guard_xid)
 on bd_sales_private.actor_mandate to bd_sales_registrar;
grant insert(singleton) on bd_sales_private.mandate_readback to bd_sales_registrar;
grant select on bd_sales_private.mandate_readback to bd_sales_pair_owner;
grant select,insert(singleton) on bd_sales_private.actor_pair to bd_sales_pair_owner;
grant insert(singleton) on bd_sales_private.actor_return to bd_sales_pair_owner;
reset role;
revoke references(workspace_id,id) on public.projects from bd_sales_private_owner restrict;
revoke references(id) on public.workspace_users from bd_sales_private_owner restrict;
`;
// Both grants and revocations occur inside the same transaction. No login holds them.
const provisionLease=`grant insert(id,normalized_email,display_email,credential_state,disabled_at,identity_purpose,service_actor_user_id,service_workspace_id,service_authority_reference),
 select(id,identity_purpose,normalized_email,service_actor_user_id,service_authority_reference,credential_state)
 on public.auth_identities to bd_sales_pair_owner;
grant insert(id,workspace_id,auth_identity_id,name,email,status,role,product_role) on public.workspace_users to bd_sales_pair_owner;
grant insert(id,workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata)
 on public.project_pipeline_permissions to bd_sales_pair_owner;`;
const returnLease=`grant select(id,workspace_id,status),update(status) on public.workspace_users to bd_sales_pair_owner;
grant select(workspace_id,project_id,user_id),delete on public.project_pipeline_permissions to bd_sales_pair_owner;`;
function inverseLease(sql){
 return sql.replaceAll('grant ','revoke ').replaceAll(' to bd_sales_pair_owner;', ' from bd_sales_pair_owner restrict;');
}
export function installationSql(){
 const original=sql('service_pair');
 const start=original.indexOf('create trigger bd_sales_workload_guard');
 const end=original.indexOf('-- No caller-selected names');
 requireOk(start>0&&end>start&&sql('metadata').includes(original.slice(start,end).trim()));
 let body=original.slice(0,start)+sql('metadata')+'\n'+as(pair)+original.slice(end);
 body=once(body,'-- Private metadata owner section.',as(meta)+'-- Private metadata owner section.');
 body=once(body,'-- Respective table owner section.',`
grant execute on function bd_sales_private.guard_pair() to neondb_owner;
reset role;
-- Respective table owner section.`);
 const prefix=enter(meta)+enter(pair)+`
grant references(workspace_id,id) on public.projects to bd_sales_private_owner;
grant references(id) on public.workspace_users to bd_sales_private_owner;
create schema bd_sales_private authorization bd_sales_private_owner;
set local role bd_sales_private_owner;
`+once(sql('registrar'),'create schema bd_sales_private;','')+`
grant usage on schema bd_sales_private to bd_sales_pair_owner,bd_sales_registrar,bd_sales_observer,bd_sales_mandate_lock_owner,neondb_owner;
grant create on schema bd_sales_private to bd_sales_pair_owner,bd_sales_mandate_lock_owner,neondb_owner;
reset role;
`;
 const locks=once(sql('mandate_locks'),'-- DBA-owned inverse guard.',`
reset role;
`+after+leave(pair)+'-- DBA-owned inverse guard.');
 return prefix+body+`
revoke all on function bd_sales_private.manage_pair(uuid,text,text,text) from public;
grant execute on function bd_sales_private.manage_pair(uuid,text,text,text) to neondb_owner;
reset role;
set local role bd_sales_private_owner;
revoke execute on function bd_sales_private.guard_pair() from neondb_owner restrict;
reset role;
grant create on schema public to bd_sales_mandate_lock_owner;
`+once(locks,'do $acl$',`
grant execute on function bd_sales_private.lock_original(uuid,uuid,text,text) to bd_sales_registrar;
do $acl$`).replace("and e.grantee<>p.proowner and not (",`and e.grantee<>p.proowner and not (
        p.oid='bd_sales_private.lock_original(uuid,uuid,text,text)'::regprocedure
        and e.grantee='bd_sales_registrar'::regrole and not e.is_grantable) and not (`)+as(meta)+`revoke create on schema bd_sales_private from neondb_owner restrict; reset role;`+leave(meta);
}

export function inverseSql(){
 let inv=once(sql('mandate_locks_rollback'),'begin;','').replace('set local row_security=off;', 'set local row_security=on;');
 inv=once(inv,'set local role crm_autonomous_metadata_owner;\nlock table',enter(registry)+'set local role crm_autonomous_metadata_owner;\nlock table');
 inv=once(inv,'reset role;\nlock table public.project_pipeline_permissions','reset role;'+leave(registry)+'lock table public.project_pipeline_permissions');
 inv=once(inv,'  bd_sales_private.lock_admin_pin,bd_sales_private.lock_profile_pin,bd_sales_private.actor_mandate,bd_sales_private.identity_restore,',
 '  bd_sales_private.lock_admin_pin,bd_sales_private.lock_profile_pin,bd_sales_private.identity_restore in share mode;\n'+enter(meta)+as(meta)+'lock table bd_sales_private.actor_mandate,');
 inv=once(inv,'do $guard$','reset role;\ndo $guard$');
 inv=once(inv,'  if exists(select from bd_sales_private.actor_pair)',`end $guard$;
set local role bd_sales_private_owner;
do $unused$ begin
  if exists(select from bd_sales_private.actor_pair)`);
 inv=once(inv,'    or exists(select from public.crm_command_receipts',`  then raise exception 'BD_SALES_RECONCILE_ONLY'; end if;
end $unused$;
reset role;
${enter(lock)}${as(lock)}
do $unused_public$ begin
  if not row_security_active('public.crm_command_receipts'::regclass) or exists(
   select from pg_policy where polrelid='public.crm_command_receipts'::regclass and not polpermissive
    and polcmd in ('*','r') and polname<>'bd_pair_lock_limit'
    and (0=any(polroles) or current_user::regrole::oid=any(polroles)))
   then raise exception 'BD_SALES_INVERSE_VISIBILITY'; end if;
  if exists(select from public.crm_command_receipts`);
 inv=once(inv,'end $guard$;\ndrop view','end $unused_public$;\nreset role;'+leave(lock)+'drop view');
 inv=once(inv,'-- Autonomous metadata owner\nset local role crm_autonomous_metadata_owner;',enter(registry)+as(registry)+sql('metadata_rollback'));
 inv=once(inv,'-- Provisioning function owner',leave(registry)+enter(pair)+as(pair));
 inv=once(inv,'-- Sales metadata owner','reset role;'+leave(pair)+as(meta));
 return inv+'\nreset role;'+leave(meta);
}
const expectedHost='ep-wandering-union-alem0781.c-3.eu-central-1.aws.neon.tech';
const project='misty-cloud-70835427',branch='br-spring-night-alyu48yp';
const ws='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101',target='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2';
const ids=[42270723,42270725,42270727,42270729,42270731,42270733,42266448];
const digest=b=>createHash('sha256').update(b).digest('hex');
async function activeEdge(c,expires){
 const result=await c.query(`select 1 from pg_auth_members m
  join pg_roles t on t.oid=m.member cross join pg_roles o
  where m.roleid=42270729 and m.member=42270731 and m.grantor=16387
  and m.set_option and not m.admin_option and not m.inherit_option
  and t.rolcanlogin and t.rolconnlimit=2 and t.rolconfig is null
  and o.oid=42270733 and o.rolcanlogin and o.rolconnlimit=1
  and o.rolconfig=array['default_transaction_read_only=on']::text[]
  and o.rolvaliduntil=t.rolvaliduntil and ($1::timestamptz is null or o.rolvaliduntil=$1)
  and not exists(select from pg_auth_members e where e.member in(42270731,42270733) and e.oid<>m.oid)`,[expires]);
 requireOk(result.rowCount===1);
}
async function snapshot(c,live=false){
 const edges=(await c.query(`select r.rolname,r.oid,to_jsonb(m) edge
 from pg_roles r join pg_auth_members m on m.roleid=r.oid
 where r.oid=any($1::oid[]) and not ((r.rolcanlogin and not ($2::boolean and r.oid in(42270731,42270733))) or r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls or r.rolinherit)
 and not exists(select from pg_auth_members x where x.member=r.oid and not ($2::boolean and x.member=42270731 and x.roleid=42270729))
 and not ($2::boolean and m.member=42270731 and m.roleid=42270729)
 order by array_position($1::oid[],r.oid)`,[ids,live])).rows;
 requireOk(edges.length===7&&edges.every(({rolname,oid,edge:e},i)=>rolname===roles[i]&&oid===ids[i]&&e.admin_option&&!e.inherit_option&&!e.set_option&&e.member==='16387'&&e.grantor==='10'));
 return digest(JSON.stringify(edges));
}
async function identity(c){
 const stream=c.connection.stream;
 requireOk(c.host===expectedHost&&stream.authorized&&stream.encrypted&&stream.servername===expectedHost);
 requireOk((await c.query(`select 1 where session_user=current_user and current_user='neondb_owner'
 and session_user::regrole::oid=16387 and current_database()='neondb'
 and current_setting('neon.project_id')=$1 and current_setting('neon.branch_id')=$2
 and not pg_is_in_recovery() and current_setting('row_security')='on'
 and exists(select from pg_stat_ssl where pid=pg_backend_pid() and ssl)`,[project,branch])).rowCount===1);
}
async function lockState(c){
 const result=await c.query('select digest from bd_sales_private.lock_install_state');
 const hash=result.rows[0]?.digest;
 requireOk(result.rowCount===1&&/^[0-9a-f]{64}$/.test(hash));return hash;
}
async function limited(c){
 requireOk((await c.query(`select 1 where not exists(
 select from pg_class t where t.oid in ('public.auth_identities'::regclass,'public.workspace_users'::regclass,
 'public.project_pipeline_permissions'::regclass) and (has_any_column_privilege('bd_sales_pair_owner',t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
 or has_table_privilege('bd_sales_pair_owner',t.oid,'DELETE,TRUNCATE,TRIGGER')))
 and not has_schema_privilege('bd_sales_mandate_lock_owner','public','CREATE')
 and not pg_has_role(session_user,'bd_sales_pair_owner','SET')`)).rowCount===1);
}
async function transact(c,until,action,mode=''){
 let committing=false;
 try{
  requireOk(Number.isSafeInteger(until)&&until>Date.now()&&until-Date.now()<=900000);
  await c.query('begin isolation level read committed read write');
  await c.query("set local search_path=pg_catalog,pg_temp;set local lock_timeout='3s';set local statement_timeout='10s';set local idle_in_transaction_session_timeout='12s';set local synchronous_commit=on");
  await identity(c);
  const x=await c.query("select set_config('bd_sales.dba_oid','16387',true),set_config('bd_sales.install_xid',pg_current_xact_id()::text,true) xid,pg_backend_pid() pid");
  requireOk((await c.query("select 1 where pg_try_advisory_xact_lock(hashtextextended('bd_sales:owner_pair',0))")).rowCount===1);
  if(mode==='CLOSE')await activeEdge(c,null);
  const baseline=await snapshot(c,mode==='CLOSE');await limited(c);
  const result=await action({baseline,...x.rows[0]});
  await c.query("reset role;set local row_security=on;set local search_path=pg_catalog,pg_temp");
  if(mode==='OPEN')await activeEdge(c,new Date(until).toISOString());
  await limited(c);requireOk(await snapshot(c,mode==='OPEN')===baseline);
  requireOk((await c.query("select 1 where pg_current_xact_id()=$1::xid8 and clock_timestamp()<to_timestamp($2::float8/1000)",[x.rows[0].xid,until])).rowCount===1&&Date.now()<until);
  committing=true;
  requireOk((await c.query('commit')).command==='COMMIT');
  return result;
 }catch{
  if(!committing)await c.query('rollback').catch(()=>{});
  throw Error(committing?'PAIR_RECONCILE_ONLY':'PAIR_INSTALL_HOLD');
 }finally{await c.end()}
}

// Protected caller independently stores a precommit record using CreateNew + fsync.
// A returned record is still pending independent primary readback.
export async function installPair(c,until,store){
 return transact(c,until,async ({baseline,xid,pid})=>{
  const sqlText=installationSql(),inverse=inverseSql();
  await c.query(sqlText);
  const proof={state:'PENDING_COMMIT',project,branch,ws,target,baseline,xid,pid,install:digest(sqlText),inverse:digest(inverse),catalog:await lockState(c)};
  requireOk(await store(proof)===digest(JSON.stringify(proof)));
  return proof;
 });
}
function match(proof){
 requireOk(proof.project===project&&proof.branch===branch&&proof.ws===ws&&proof.target===target&&
  proof.install===digest(installationSql())&&proof.inverse===digest(inverseSql()));
}
export async function observePair(c,proof){
 try{
  match(proof);
  await c.query("begin isolation level repeatable read read only;set local search_path=pg_catalog,pg_temp");
  await identity(c);await limited(c);
  requireOk(await snapshot(c)===proof.baseline&&await lockState(c)===proof.catalog);
  requireOk((await c.query(`select 1 where not exists(select from pg_stat_activity where pid=$1)
   and (select count(*) from pg_policy where polrelid in ('public.crm_autonomous_workloads'::regclass,
    'public.crm_autonomous_access_grants'::regclass) and polname in ('bd395_pair_read','bd395_pair_limit')
    and polcmd='r' and polroles=array[42270727::oid])=4
   and (select count(*) from pg_trigger where tgfoid='bd_sales_private.guard_pair()'::regprocedure
    and not tgisinternal and tgenabled='O')=6
   and not exists(select from pg_proc p where p.pronamespace='bd_sales_private'::regnamespace
    and p.proname in ('begin_read','accept_once') and exists(
     select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) e where e.grantee<>p.proowner))
   and not exists(select from pg_roles where oid=any($2::oid[]) and has_function_privilege(oid,
      'bd_sales_private.manage_pair(uuid,text,text,text)','EXECUTE'))`,[proof.pid,ids.filter(x=>x!==42270727)])).rowCount===1);
  requireOk((await c.query('rollback')).command==='ROLLBACK');
  return {...proof,state:'PAIR_CATALOG_CONFIRMED'};
 }finally{await c.end()}
}
export async function reverseUnusedPair(c,until,proof){
 return transact(c,until,async ({baseline})=>{
  match(proof);requireOk(baseline===proof.baseline&&await lockState(c)===proof.catalog);
  await c.query("select set_config('bd_sales.install_digest',$1,true)",[proof.catalog]);
  await c.query(inverseSql());
  requireOk((await c.query("select 1 where to_regnamespace('bd_sales_private') is null and to_regprocedure('public.bd_sales_lock_owner_session(uuid,uuid,timestamptz)') is null")).rowCount===1);
  return 'UNUSED_INVERSE_PENDING_READBACK';
 });
}
// Only the protected owner session provider resolves sessionId. No web input or default.
export async function managePair(c,until,proof,admission,action,persist){
 return transact(c,until,async ({baseline,xid,pid})=>{
  match(proof);requireOk(proof.state==='PAIR_CATALOG_CONFIRMED'&&baseline===proof.baseline&&await lockState(c)===proof.catalog);
  requireOk(['PROVISION','RETURN'].includes(action)&&admission.workspaceId===ws&&admission.projectId===target&&
    (action==='RETURN'||(admission.status==='MANDATE_READ_BACK'&&Date.now()<Date.parse(admission.validUntil))));
  await c.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[ws,admission.ownerActor]);
  const lease=action==='PROVISION'?provisionLease:returnLease;
  await c.query(lease);
  const r=await c.query('select * from bd_sales_private.manage_pair($1,$2,$3,$4)',
     [action==='PROVISION'?null:admission.sessionId,admission.reference,admission.originalDigest,action]);
  requireOk(r.rowCount===1&&r.rows[0].recipient_id!==r.rows[0].workload_actor_id);
  await c.query(inverseLease(lease));
  requireOk(await lockState(c)===proof.catalog);
  const result={state:'PENDING_COMMIT',action,xid,pid,reference:admission.reference,catalog:proof.catalog,...r.rows[0]};
  requireOk(await persist(result)===digest(JSON.stringify(result)));return result;
 });
}

// No credential is created here. Both login passwords must have been rotated
// separately under NOLOGIN by the protected branch administrator.
export async function registerWindow(c,until,proof,mode){
 return transact(c,until,async ({baseline})=>{
  match(proof);
  requireOk(proof.state==='PAIR_CATALOG_CONFIRMED'&&baseline===proof.baseline&&['OPEN','CLOSE'].includes(mode));
  if(mode==='OPEN'){
   requireOk(await lockState(c)===proof.catalog);
   requireOk((await c.query(`select 1 from pg_roles where oid in (42270731,42270733)
    and (rolvaliduntil is null or rolvaliduntil<=clock_timestamp())
    and rolconnlimit=0 and rolconfig is null`)).rowCount===2);
   const expires=new Date(until).toISOString();
   await c.query(`grant bd_sales_registrar to bd_sales_register_transport with set true, inherit false, admin false granted by neondb_owner;
    alter role bd_sales_observer set default_transaction_read_only=on;
    alter role bd_sales_observer login connection limit 1 valid until '${expires}';
    alter role bd_sales_register_transport login connection limit 2 valid until '${expires}'`);
  }else{
   await c.query(closeLogins);
  }
  return mode;
 },mode);
}
export async function assertRegistrarEnded(c){
 try{
  await c.query('begin isolation level repeatable read read only');
  await identity(c);await snapshot(c);
  requireOk((await c.query(`select 1 from pg_roles where oid in (42270731,42270733)
   and rolconnlimit=0 and rolconfig is null and rolvaliduntil<=clock_timestamp()
   and not exists(select from pg_stat_activity where usesysid in (42270731,42270733))`)).rowCount===2);
  await c.query('rollback');return 'REGISTRAR_ENDED';
 }finally{await c.end()}
}


// One fresh primary session after managed transaction closure. No broad list or raw identity output.
export async function observePairAction(c,proof,record){
 try{
  match(proof);
  const returned=record.action==='RETURN';
  requireOk((returned||record.action==='PROVISION')&&record.catalog===proof.catalog&&
    record.recipient_id!==record.workload_actor_id&&record.state==='PENDING_COMMIT');
  await c.query('begin isolation level repeatable read read only;set local search_path=pg_catalog,pg_temp');
  await identity(c);await limited(c);
  requireOk(await snapshot(c)===proof.baseline&&await lockState(c)===proof.catalog);
  const result=await c.query(`select 1 where not exists(select from pg_stat_activity where pid=$1)
    and (select count(*) from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
      where u.workspace_id=$2 and u.id in ($3::uuid,$4::uuid)
      and u.status=case when $6 then 'suspended' else 'active' end
      and u.role='agent' and u.product_role='novalure_operator' and u.password_hash is null
      and i.service_actor_user_id=u.id and i.service_workspace_id=u.workspace_id
      and i.identity_purpose=case when u.id=$3 then 'bd_sales_workload' else 'bd_sales_recipient' end
      and i.service_authority_reference=$5 and i.service_project_id is null
      and i.credential_state='disabled' and i.disabled_at is not null and i.password_hash is null)=2
    and not exists(select from public.auth_sessions where workspace_id=$2 and workspace_user_id in($3,$4))
    and (select count(*) from public.project_pipeline_permissions where user_id in($3,$4))=case when $6 then 0 else 1 end
    and ($6 or exists(select from public.project_pipeline_permissions where workspace_id=$2 and user_id=$4
      and project_id=$7 and can_read and can_edit_deals and not can_move_deals and not can_close_deals and not can_reopen_deals))
    and not exists(select from pg_class where oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
      'public.auth_sessions'::regclass,'public.project_pipeline_permissions'::regclass) and relrowsecurity)`,
    [record.pid,ws,record.workload_actor_id,record.recipient_id,record.reference,returned,target]);
  requireOk(result.rowCount===1&&(await c.query('rollback')).command==='ROLLBACK');
  return Object.freeze({...record,state:returned?'PAIR_RETURNED':'PAIR_READ_BACK',taskCreated:false,grantRegistered:false});
 }finally{await c.end()}
}

// The independently supervised credential window is closed before the first
// provisioning call. Never provision after uncertain registration or on retry.
export async function issueFirstPair({openAdmin,registerOnce,receipt,proof,until,persist,signal}){
 match(proof);
 requireOk(signal instanceof AbortSignal&&!signal.aborted&&proof.state==='PAIR_CATALOG_CONFIRMED'&&until>Date.now()&&until-Date.now()<=900000);
 const hardEnd=Math.min(until,Date.parse(receipt.validUntil));
 requireOk(Number.isSafeInteger(hardEnd)&&hardEnd>Date.now()+60000);
 const credsEnd=hardEnd-30000;
 let admission;
 await registerWindow(await openAdmin(),credsEnd,proof,'OPEN');
 try {
  admission=await registerOnce(Object.freeze({...receipt}));
 }finally{
  await registerWindow(await openAdmin(),hardEnd,proof,'CLOSE');
  await assertRegistrarEnded(await openAdmin());
 }
 requireOk(!signal.aborted&&admission.status==='MANDATE_READ_BACK'&&admission.reference===receipt.reference&&
  admission.originalDigest===receipt.originalDigest&&admission.validUntil===receipt.validUntil&&Date.now()<hardEnd);
 const record=await managePair(await openAdmin(),hardEnd,proof,admission,'PROVISION',async r=>{requireOk(!signal.aborted);const saved=await persist(r);requireOk(!signal.aborted);return saved});
 return observePairAction(await openAdmin(),proof,record);
}
const closeLogins=`alter role bd_sales_observer nologin connection limit 0 password null valid until 'epoch';
    alter role bd_sales_register_transport nologin connection limit 0 password null valid until 'epoch';
    alter role bd_sales_observer reset default_transaction_read_only;
    revoke bd_sales_registrar from bd_sales_register_transport granted by neondb_owner restrict`;

// Run outside the registrar process, using its own authenticated DBA connection.
// Never extend either login. Match the exact OIDs, assignment end and member
// edge again under the same advisory lock as the normal close. If already
// closed, do not change anything. Never terminate unrelated sessions.
export async function watchRegistrarEnd(openAdmin,end,ready,stop){
 requireOk(Number.isSafeInteger(end)&&end>Date.now()&&end-Date.now()<=900000&&stop instanceof AbortSignal);
 const c=await openAdmin();
 try{
  await identity(c);await snapshot(c);await limited(c);
 }finally{await c.end()}
 await ready({supervisorPid:process.pid,transport:42270731,observer:42270733,end});
 await new Promise(resolve=>{
    const timer=setTimeout(done,Math.max(0,end-Date.now()));
    function done(){clearTimeout(timer);stop.removeEventListener('abort',done);resolve()}
    stop.addEventListener('abort',done,{once:true});if(stop.aborted)done();
 });
 const closer=await openAdmin();
 try{
  await closer.query("begin;set local lock_timeout='5s';set local statement_timeout='8s'");
  await identity(closer);
  await closer.query("select pg_advisory_xact_lock(hashtextextended('bd_sales:owner_pair',0))");
  const res=await closer.query("select oid from pg_roles where oid in (42270731,42270733) and rolcanlogin");
  if(res.rowCount){
   await activeEdge(closer,new Date(end).toISOString());
   await snapshot(closer,true);
   await closer.query(closeLogins);
   await snapshot(closer);
  }
  requireOk((await closer.query('commit')).command==='COMMIT');
 }finally{await closer.end()}
 return assertRegistrarEnded(await openAdmin());
}

// Passed a private, independently ACL-qualified operator directory. The caller
// seals the digest separately. Never derives a pin by scanning the directory.
export function pairReceiptStore(directory,order){
 requireOk(typeof order==='string'&&/^[a-f0-9]{32}$/.test(order));
 return async record=>{
  const {open,lstat,realpath}=await import('node:fs/promises');
  const {join,resolve}=await import('node:path');
  requireOk(directory===resolve(directory)&&await realpath(directory)===directory&&
    record.state==='PENDING_COMMIT'&&/^[a-f0-9]{64}$/.test(record.catalog));
  const folder=await lstat(directory,{bigint:true});
  requireOk(folder.isDirectory()&&!folder.isSymbolicLink());
  const kind=record.action??'INSTALL';
  requireOk(['INSTALL','PROVISION','RETURN'].includes(kind));
  const allowed=kind==='INSTALL'?['state','project','branch','ws','target','baseline','xid','pid','install','inverse','catalog']:
    ['state','action','xid','pid','reference','catalog','workload_actor_id','recipient_id'];
  requireOk(Object.keys(record).sort().join()===allowed.sort().join());
  const bytes=Buffer.from(JSON.stringify(record));
  const path=join(directory,order+'.'+kind+'.json');
  const fd=await open(path,'wx+',0o600);
  try{
   await fd.writeFile(bytes);await fd.sync();
   const info=await fd.stat({bigint:true}),readback=Buffer.alloc(bytes.length);
   const result=await fd.read(readback,0,bytes.length,0);
   const real=await lstat(path,{bigint:true}),now=await lstat(directory,{bigint:true});
   requireOk(real.isFile()&&real.nlink===1n&&real.dev===info.dev&&real.ino===info.ino&&
     folder.ino===now.ino&&folder.dev===now.dev&&real.size===BigInt(bytes.length)&&
     await realpath(path)===path&&result.bytesRead===bytes.length&&bytes.equals(readback));
   return digest(readback);
  }finally{await fd.close()}
 };
}
