import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import pg from 'pg';
import {startLocalSalesDb,applySalesSchema,LocalSalesPool} from './lib/local-sales-db.mjs';
import {registerAutonomousCrmAccess,type AutonomousCrmRegistration} from '../src/lib/crm-autonomous-registration';
import {handleAutonomousCrmModules,autonomousModuleDelegationDomain,autonomousModuleReconciliationDomain} from '../src/lib/crm-autonomous-modules';
import {handleAutonomousCrmNonexecution,autonomousNonexecutionDomain} from '../src/lib/crm-autonomous-nonexecution';
import {crmPayloadDigest} from '../src/lib/crm-command';
import { handleWorkspaceTaskAccess, workspaceTaskAccessContract, workspaceTaskReceiverDomain } from "../src/lib/crm-workspace-task-access";
import { studioEnquiryProject } from "../src/lib/studio-enquiry-contract";
import {CRM_MACHINE_WORKSPACE_ID,CRM_MACHINE_ISSUER,CRM_MACHINE_AUDIENCE,CRM_MACHINE_OWNER_ID,CRM_MACHINE_PROJECT_ID,CRM_MACHINE_SUBJECT,type CrmMachineAuthOptions} from '../src/lib/crm-machine-auth';
import type {TenantPool} from '../src/lib/db/tenant-client';
import {closeLocalTestPool} from '../src/lib/db/local-test-transport';

// One existing disposable loopback harness. This is a real non-superuser
// original-owner / NOLOGIN metadata-owner composition, never a native proof.
test('Core Task V2 installation preserves original owners, setup capability and runtime ACLs', {timeout:240_000},async t=>{
 const db=await startLocalSalesDb({database:'neondb'});let owner:pg.Pool|undefined;
 const sql=(name:string)=>readFile(`migrations/staged/${name}.sql`,'utf8');
 const meta='crm_autonomous_metadata_owner',actor=randomUUID(),project=randomUUID(),source=randomUUID(),mission=randomUUID(),workload=randomUUID();
 const signer=generateKeyPairSync('ed25519'),recovery=generateKeyPairSync('ed25519'),publicKey=signer.publicKey.export({format:'der',type:'spki'}).toString('base64url');
 try{
  await applySalesSchema(db,{maxMigrationNumber:90});
  // Production-shaped INITIAL fixture: original owner is a real login with the
  // existing operator capability. No stage may transfer these tables afterwards.
  await db.admin.query('create role neondb_owner login inherit nosuperuser createrole createdb bypassrls replication');
  await db.admin.query('alter schema public owner to neondb_owner');
  const originalTables=(await db.admin.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by c.relname")).rows.map((r:{relname:string})=>r.relname);
  for(const name of originalTables)await db.admin.query(`alter table public.${name} owner to neondb_owner`);
  await db.admin.query('alter function public.crm_reject_immutable_mutation() owner to neondb_owner;alter function public.crm_set_sales_classification() owner to neondb_owner');
  await db.admin.query('grant update(operating_model,customer_type,team_structure,active_calendar_provider,setup_state,updated_at) on workspaces to novalure_app');
  // Existing migration 101 grants this same read ACL in Production.
  await db.admin.query('grant select on public.workspace_module_settings to novalure_tenant_app');
  owner=new LocalSalesPool({host:'127.0.0.1',port:db.port,user:'neondb_owner',database:'neondb',max:2});
  const c=await owner.connect();
  try{
   await c.query('begin');await c.query(await sql('workspace_setup_owner'));
   await c.query('grant create on schema public to crm_workspace_setup_owner;grant crm_workspace_setup_owner to neondb_owner with admin false,inherit false,set true;set local role crm_workspace_setup_owner');
   const setupProfile=(await c.query("select r.rolname,r.rolcanlogin,r.rolinherit,r.rolsuper,r.rolbypassrls,r.rolcreatedb,r.rolcreaterole,r.rolreplication,current_user=session_user as same_user,pg_has_role('novalure_app',r.oid,'MEMBER') as app_member,pg_has_role('novalure_tenant_app',r.oid,'MEMBER') as tenant_member,exists(select 1 from pg_auth_members m where m.member=r.oid) as own_membership,exists(select 1 from pg_class c where c.relowner=r.oid) as own_relation,exists(select 1 from pg_namespace n where n.nspowner=r.oid) as own_schema,exists(select 1 from pg_database d where d.datdba=r.oid) as own_database,has_schema_privilege(current_user,'public','USAGE') as usage,has_schema_privilege(current_user,'public','CREATE') as create_schema from pg_roles r where rolname=current_user")).rows[0];
   assert.deepEqual(setupProfile,{rolname:'crm_workspace_setup_owner',rolcanlogin:false,rolinherit:false,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false,same_user:false,app_member:false,tenant_member:false,own_membership:false,own_relation:false,own_schema:false,own_database:false,usage:true,create_schema:true});
   await c.query(await sql('workspace_setup_runtime'));
   await c.query('reset role;revoke create on schema public from crm_workspace_setup_owner;revoke crm_workspace_setup_owner from neondb_owner granted by current_user');await c.query('commit');
  }catch(e){await c.query('rollback');throw e;}finally{c.release();}
  const profile=async()=> (await db.admin.query(`select jsonb_build_object(
   'relations',(select jsonb_agg(jsonb_build_object('id',c.oid,'owner',c.relowner,'rls',c.relrowsecurity,'forced',c.relforcerowsecurity) order by c.oid) from pg_class c where c.oid=any(select to_regclass('public.'||t) from unnest($1::text[]) t)),
   'calendarCommunicationColumns',(select jsonb_agg(jsonb_build_object('relation',a.attrelid,'number',a.attnum,'name',a.attname,'type',a.atttypid,'notNull',a.attnotnull,'default',pg_get_expr(ad.adbin,ad.adrelid)) order by a.attrelid,a.attnum) from pg_attribute a left join pg_attrdef ad on ad.adrelid=a.attrelid and ad.adnum=a.attnum where a.attrelid in('calendar_events'::regclass,'conversations'::regclass) and a.attnum>0 and not a.attisdropped),
   'calendarCommunicationTriggers',(select jsonb_agg(jsonb_build_object('relation',tgrelid,'name',tgname,'definition',pg_get_triggerdef(oid)) order by tgrelid,tgname) from pg_trigger where tgrelid in('calendar_events'::regclass,'conversations'::regclass) and not tgisinternal),
   'setup',(select jsonb_agg(jsonb_build_object('owner',p.proowner,'acl',p.proacl,'body',pg_get_functiondef(p.oid)) order by p.oid) from pg_proc p where p.proname in('crm_lock_workspace_setup','crm_update_workspace_setup')),
   'setupColumns',(select jsonb_agg(to_jsonb(x) order by rel,attnum,privilege_type) from(select a.attrelid as rel,a.attnum,g.* from pg_attribute a cross join lateral aclexplode(nullif(a.attacl,'{}'::aclitem[])) g where g.grantee='crm_workspace_setup_owner'::regrole)x),
   'runtimeTables',(select jsonb_agg(to_jsonb(x) order by oid,grantor,grantee,privilege_type) from(select c.oid,a.* from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where c.oid=any(select to_regclass('public.'||t) from unnest($1::text[]) t) and a.grantee is distinct from to_regrole($2)::oid)x),
   'runtimeColumns',(select jsonb_agg(to_jsonb(x) order by attrelid,attnum,grantor,grantee,privilege_type) from(select a.attrelid,a.attnum,g.* from pg_attribute a cross join lateral aclexplode(nullif(a.attacl,'{}'::aclitem[])) g where a.attrelid=any(select to_regclass('public.'||t) from unnest($1::text[]) t) and g.grantee is distinct from to_regrole($2)::oid)x)) as profile`,[originalTables,meta])).rows[0].profile;
  const before=await profile();assert.equal(before.setupColumns.length,32);
  const installer=await owner.connect();
  try{
   await installer.query('begin');await installer.query(await sql('evelyn_autonomous_core_prepare'));
   await installer.query(`grant create on schema public to ${meta};grant ${meta} to neondb_owner with admin false,inherit false,set true;set local role ${meta}`);
   await installer.query('savepoint no_forged_profile');await assert.rejects(installer.query("create or replace function public.crm_autonomous_core_installation() returns boolean language sql as 'select true'"),/owner|permission/i);await installer.query('rollback to savepoint no_forged_profile;release savepoint no_forged_profile');
   for(const stage of ['access','personal_source','modules','business_authority','nonexecution'])await installer.query(await sql('evelyn_autonomous_'+stage));
   await installer.query('reset role');await installer.query(await sql('evelyn_autonomous_core_finalize'));
   await installer.query(`revoke create on schema public from ${meta};revoke ${meta} from neondb_owner granted by current_user`);
   await installer.query('commit');
  }catch(e){await installer.query('rollback');throw e;}finally{installer.release();}
  await t.test('actual two-owner SQL preserves every original profile and removes temporary authority',async()=>{
   assert.deepEqual(await profile(),before);
   assert.equal((await db.admin.query("select to_regprocedure('public.crm_autonomous_core_installation()') is null as gone")).rows[0].gone,true);
   assert.equal((await db.admin.query("select to_regprocedure('public.crm_read_autonomous_communication(uuid)') is null and to_regprocedure('public.crm_write_autonomous_communication(uuid,bigint,text,boolean)') is null as unavailable")).rows[0].unavailable,true);
   const r=(await db.admin.query(`select not rolcanlogin and not rolinherit and not rolsuper and not rolbypassrls and not rolcreatedb and not rolcreaterole and not rolreplication and not has_schema_privilege(oid,'public','CREATE') and not pg_has_role('novalure_app',oid,'MEMBER') as safe from pg_roles where rolname=$1`,[meta])).rows[0];assert.equal(r.safe,true);
   for(const [table,column]of [['auth_sessions','token_hash'],['auth_identities','password_hash'],['auth_identities','mfa_secret_ciphertext'],['crm_command_receipts','response'],['contacts','name'],['crm_offers','id'],['tasks','title']])assert.equal((await db.admin.query('select has_column_privilege($1,$2,$3,\'SELECT\') as allowed',[meta,table,column])).rows[0].allowed,false);
  });
  await db.admin.query("insert into workspaces(id,name,operating_model,customer_type) values($1,'SYNTHETIC Core V2','novalure_internal','novalure_internal') on conflict(id) do update set operating_model='novalure_internal',customer_type='novalure_internal'",[CRM_MACHINE_WORKSPACE_ID]);
  await db.admin.query("insert into workspace_users(id,workspace_id,name,email,role,product_role,status) values($1,$2,'SYNTHETIC Core Actor','core-v2@example.invalid','agent','novalure_operator','active')",[actor,CRM_MACHINE_WORKSPACE_ID]);
  await db.admin.query("insert into projects(id,workspace_id,name,type) values($1,$2,'SYNTHETIC Core Project','Internal')",[project,CRM_MACHINE_WORKSPACE_ID]);
  await db.admin.query('insert into project_pipeline_permissions(workspace_id,project_id,user_id,can_read,can_edit_deals) values($1,$2,$3,true,true)',[CRM_MACHINE_WORKSPACE_ID,project,actor]);
  await db.admin.query("insert into tasks(id,workspace_id,project_id,title) values($1,$2,$3,'SYNTHETIC Core Task')",[source,CRM_MACHINE_WORKSPACE_ID,project]);
  const registration=(extra:Partial<AutonomousCrmRegistration>={}):AutonomousCrmRegistration=>({workloadId:workload,workloadActorId:actor,grantId:randomUUID(),actorId:actor,projectId:project,sourceId:source,taskId:mission,departmentId:'SALES',agentId:'core.department',entity:'Task',scopes:['crm.tasks.read','crm.tasks.write'],publicKey,authorityReference:'SYNTHETIC Core profile',expiresAt:null,module:{contractVersion:'crm-autonomous-access-v2',readFields:['title'],writeFields:['title'],relatedResources:{},lifecycleMode:'EXISTING'},...extra});
  const provision=async(r:AutonomousCrmRegistration)=>{const c=await owner!.connect();try{await c.query(`grant ${meta} to neondb_owner with admin false,inherit false,set true;set role ${meta}`);return await registerAutonomousCrmAccess(c,r);}finally{await c.query(`reset role;revoke ${meta} from neondb_owner granted by current_user`);c.release();}};
  const parent=registration();await provision(parent);const child=registration({agentId:'core.child',module:{...parent.module!,parentGrantId:parent.grantId,delegationKind:'SUBAGENT'}});await provision(child);
  const body=(operation='Read',patch:Record<string,unknown>={},expectedVersion:number|null=null)=>({contractVersion:'crm-autonomous-access-v2',operation,patch,expectedVersion,idempotencyKey:randomUUID(),correlationId:randomUUID()});
  const auth=():CrmMachineAuthOptions=>{const now=Math.floor(Date.now()/1000);return {env:{CRM_MACHINE_AUTH_ENABLED:'1',CRM_AUTONOMOUS_NONEXECUTION_ENABLED:'1',VERCEL_ENV:'production',NODE_ENV:'production'},verifier:async()=>({protectedHeader:{alg:'RS256',typ:'JWT',kid:'synthetic-core'},payload:{iss:CRM_MACHINE_ISSUER,aud:CRM_MACHINE_AUDIENCE,sub:CRM_MACHINE_SUBJECT,project_id:CRM_MACHINE_PROJECT_ID,owner_id:CRM_MACHINE_OWNER_ID,environment:'production',iat:now-1,nbf:now-1,exp:now+3600,jti:randomUUID()}})} as CrmMachineAuthOptions;};
  const bearer=`eyJ${'a'.repeat(20)}.${'b'.repeat(24)}.${'c'.repeat(24)}`;
  const proof=(id:string,b:Record<string,unknown>,domain:string)=>{const now=Math.floor(Date.now()/1000),p=Buffer.from(JSON.stringify({issuedAt:now,expiresAt:now+60,nonce:randomUUID(),requestHash:crmPayloadDigest(b)})).toString('base64url');return `v1.${id}.${p}.${sign(null,Buffer.from(`${domain}.${id}.${p}`),signer.privateKey).toString('base64url')}`;};
  const call=async(id:string,b=body(),reconcile=false)=>{const r=await handleAutonomousCrmModules(new Request('https://crm.invalid/api/integrations/evelyn/access',{method:'POST',headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json','x-evelyn-delegation':proof(id,b,reconcile?autonomousModuleReconciliationDomain:autonomousModuleDelegationDomain),...(reconcile?{'x-evelyn-reconcile-only':'1'}:{})},body:JSON.stringify(b)}),{pool:db.pool as unknown as TenantPool,machineAuth:auth()});return {status:r.status,body:await r.json()};};
  let applied:ReturnType<typeof body>;
  await t.test('actual Parent/Child Describe Read title Update Restore and Reconcile run without business SELECT',async()=>{
   for(const r of [parent,child])for(const op of ['DescribeAssignment','Read']){const out=await call(r.grantId,body(op));assert.equal(out.status,200,JSON.stringify(out.body));}
   applied=body('Update',{title:'SYNTHETIC changed Core Task'},1);const first=await call(child.grantId,applied);assert.equal(first.status,200,JSON.stringify(first.body));
   const replay=await call(child.grantId,applied);assert.equal(replay.status,200,JSON.stringify(replay.body));assert.equal(replay.body.auditReference,first.body.auditReference);
   const reconcile=await call(child.grantId,applied,true);assert.equal(reconcile.status,200,JSON.stringify(reconcile.body));assert.equal(reconcile.body.auditReference,first.body.auditReference);
   const restored=await call(parent.grantId,body('Update',{title:'SYNTHETIC Core Task'},2));assert.equal(restored.status,200,JSON.stringify(restored.body));
  });
  await t.test('broader entity Create and field registrations fail without metadata commit',async()=>{
   const baseline=(await db.admin.query('select count(*)::int as n from crm_autonomous_access_grants')).rows[0].n;
   await assert.rejects(provision(registration({entity:'Contact',scopes:['crm.contacts.read'],module:{...parent.module!,readFields:['name'],writeFields:[]}})));
   await assert.rejects(provision(registration({scopes:['crm.tasks.read','crm.tasks.create'],module:{...parent.module!,lifecycleMode:'CREATE'}})));
   await assert.rejects(provision(registration({module:{...parent.module!,readFields:['title','status']}})));
   assert.equal((await db.admin.query('select count(*)::int as n from crm_autonomous_access_grants')).rows[0].n,baseline);
  });
  await t.test('actual runtime Close reads only receipt metadata and fences later Task effect',async()=>{
   const authority=randomUUID(),control=randomUUID(),b=body('Update',{title:'SYNTHETIC never applied'},3),binding={grantId:child.grantId,workspaceId:CRM_MACHINE_WORKSPACE_ID,sourceId:source,taskId:mission,departmentId:'SALES',agentId:child.agentId,entity:'Task',crmProjectId:project,controlProjectId:control,missionId:randomUUID(),attemptId:randomUUID(),effectId:randomUUID(),registryVersion:'1',targetDigest:'a'.repeat(64),artifactDigest:'b'.repeat(64),requestDigest:crmPayloadDigest(b)};
   const c=await owner!.connect();try{await c.query(`grant ${meta} to neondb_owner with admin false,inherit false,set true;set role ${meta}`);await c.query("insert into crm_autonomous_recovery_authorities(id,workload_id,control_project_id,grant_ids,recovery_public_key,authority_reference,expires_at) values($1,$2,$3,array[$4::uuid],$5,'SYNTHETIC Core recovery',clock_timestamp()+interval '1 hour')",[authority,workload,control,child.grantId,recovery.publicKey.export({format:'der',type:'spki'}).toString('base64url')]);}finally{await c.query(`reset role;revoke ${meta} from neondb_owner granted by current_user`);c.release();}
   const now=Math.floor(Date.now()/1000),p=Buffer.from(JSON.stringify({...binding,issuedAt:now,expiresAt:now+60,nonce:randomUUID()})).toString('base64url');
   const response=await handleAutonomousCrmNonexecution(new Request('https://crm.invalid/api/integrations/evelyn/access',{method:'POST',headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json','x-evelyn-close-without-effect':'1','x-evelyn-recovery':`v1.${authority}.${p}.${sign(null,Buffer.from(`${autonomousNonexecutionDomain}.${authority}.${p}`),recovery.privateKey).toString('base64url')}`},body:JSON.stringify(b)}),{pool:db.pool as unknown as TenantPool,machineAuth:auth()});
   const closed=await response.json();assert.equal(response.status,200,JSON.stringify(closed));assert.equal(closed.outcome,'NO_EFFECT');assert.equal((await call(child.grantId,b)).status,409);
  });
  await t.test("workspace Task access reuses durable authorization, exact signatures, canonical status and receipts", async () => {
    const grantId = randomUUID();
    const stage = await owner!.connect();
    try {
      await stage.query(`begin;grant create on schema public to ${meta};grant ${meta} to neondb_owner with admin false,inherit false,set true;set local role ${meta}`);
      await stage.query(await sql("evelyn_workspace_task_access"));
      await stage.query(`insert into public.crm_workspace_task_access_grants
        (id,workload_id,workspace_id,actor_user_id,authority_reference,delegation_public_key)
        values($1,$2,$3,$4,'SYNTHETIC workspace task authorization',$5)`,
      [grantId, workload, CRM_MACHINE_WORKSPACE_ID, actor, publicKey]);
      await stage.query(`reset role;revoke create on schema public from ${meta};revoke ${meta} from neondb_owner granted by current_user;commit`);
    } catch (error) {
      await stage.query("rollback");
      throw error;
    } finally { stage.release(); }
    assert.deepEqual(await profile(), before);

    const pins = { receiverDeploymentId: "dpl_SyntheticTaskAccess", receiverRevision: "f".repeat(40) };
    const env: NodeJS.ProcessEnv = { ...auth().env, NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
      VERCEL_PROJECT_ID: studioEnquiryProject, VERCEL_DEPLOYMENT_ID: pins.receiverDeploymentId, VERCEL_GIT_COMMIT_SHA: pins.receiverRevision };
    const requestBody = (operation: string, patch: Record<string, unknown> = {}, expectedVersion: number | null = null) =>
      ({ ...body(operation, patch, expectedVersion), contractVersion: workspaceTaskAccessContract });
    const signRequest = (command: ReturnType<typeof requestBody>, proofPins: typeof pins | null = pins, targetGrant: string = grantId) => {
      const now = Math.floor(Date.now()/1000);
      const payload = Buffer.from(JSON.stringify({ issuedAt: now, expiresAt: now+60, nonce: randomUUID(),
        requestHash: crmPayloadDigest(command), ...proofPins })).toString("base64url");
      return `v1.${targetGrant}.${payload}.${sign(null, Buffer.from(`${workspaceTaskReceiverDomain}.${targetGrant}.${payload}`), signer.privateKey).toString("base64url")}`;
    };
    const invoke = async (command: ReturnType<typeof requestBody>, delegation = signRequest(command)) => {
      const response = await handleWorkspaceTaskAccess(new Request("https://crm.invalid/api/integrations/evelyn/access", {
        method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-delegation": delegation },
        body: JSON.stringify(command),
      }), { pool: db.pool as unknown as TenantPool, machineAuth: { ...auth(), env } });
      return { status: response.status, headers: response.headers, result: await response.json() };
    };

    const baseline = await invoke(requestBody("CountOpenTasks"));
    assert.equal(baseline.status, 200, JSON.stringify(baseline.result));
    assert.deepEqual(Object.keys(baseline.result.data), ["openTasks"]);
    const originalCount = baseline.result.data.openTasks.count;
    assert.ok(Number.isSafeInteger(originalCount));
    assert.equal(new Date(baseline.result.data.openTasks.asOf).toISOString(), baseline.result.data.openTasks.asOf);
    assert.equal(baseline.headers.get("cache-control"), "private, no-store");

    const edit = randomUUID(), unassigned = randomUUID(), exclusion = randomUUID(), foreign = randomUUID(), foreignWorkspace = randomUUID();
    await db.admin.query("insert into workspaces(id,name,operating_model,customer_type) values($1,'SYNTHETIC Other Workspace','self_service_customer','real_estate_broker')", [foreignWorkspace]);
    await db.admin.query(`insert into tasks(id,workspace_id,project_id,title,status,metadata) values
      ($1,$2,$3,'SYNTHETIC edited task','open','{}'),($4,$2,null,'SYNTHETIC projectless task','open','{}'),
      ($5,$2,$3,'SYNTHETIC ignored task','open','{"websiteSales":{"syntheticTest":true}}'),($6,$7,null,'SYNTHETIC foreign task','open','{}')`,
    [edit, CRM_MACHINE_WORKSPACE_ID, project, unassigned, exclusion, foreign, foreignWorkspace]);
    assert.equal((await invoke(requestBody("CountOpenTasks"))).result.data.openTasks.count, originalCount + 2);

    const initial = await invoke(requestBody("ReadTaskStatus", { taskId: edit }));
    assert.equal(initial.status, 200, JSON.stringify(initial.result));
    assert.deepEqual(Object.keys(initial.result.data).sort(), ["status","taskId","updatedAt","version"]);
    assert.equal(initial.result.data.status, "open");
    const correlated = (await db.admin.query(`select operation,correlation_id,audit_reference
      from crm_workspace_task_access_events where workspace_id=$1 and correlation_id=any($2::uuid[]) order by operation`,
    [CRM_MACHINE_WORKSPACE_ID, [baseline.result.correlationId, initial.result.correlationId]])).rows;
    assert.deepEqual(correlated, [
      { operation: "CountOpenTasks", correlation_id: baseline.result.correlationId, audit_reference: baseline.result.auditReference },
      { operation: "ReadTaskStatus", correlation_id: initial.result.correlationId, audit_reference: initial.result.auditReference },
    ]);
    const change = requestBody("UpdateTaskStatus", { taskId: edit, status: "done" }, initial.result.data.version);
    const firstSignature = signRequest(change), updated = await invoke(change, firstSignature);
    assert.equal(updated.status, 200, JSON.stringify(updated.result));
    assert.equal(updated.result.data.status, "done");
    assert.equal(updated.result.data.version, initial.result.data.version + 1);
    assert.equal(updated.result.replayed, false);
    assert.equal((await invoke(change, firstSignature)).status, 409);
    const replay = await invoke(change);
    assert.equal(replay.status, 200, JSON.stringify(replay.result));
    assert.equal(replay.result.replayed, true);
    assert.equal(replay.result.auditReference, updated.result.auditReference);
    assert.equal(replay.result.data.version, updated.result.data.version);
    assert.equal((await invoke(requestBody("UpdateTaskStatus", { taskId: edit, status: "open" }, initial.result.data.version))).status, 409);
    assert.equal((await invoke(requestBody("CountOpenTasks"))).result.data.openTasks.count, originalCount + 1);

    assert.equal((await invoke(requestBody("ReadTaskStatus", { taskId: foreign }))).status, 403);
    assert.equal((await invoke(requestBody("UpdateTaskStatus", { taskId: foreign, status: "done" }, 1))).status, 403);
    assert.equal((await invoke(requestBody("ReadTaskStatus", { taskId: exclusion }))).status, 403);
    assert.equal((await invoke(requestBody("CountOpenTasks", { workspaceId: foreignWorkspace }))).status, 400);
    const count = requestBody("CountOpenTasks");
    assert.equal((await invoke(count, signRequest(count, null))).status, 401);
    assert.equal((await invoke(count, signRequest(count, { ...pins, receiverRevision: "e".repeat(40) }))).status, 403);
    assert.equal((await invoke(count, signRequest(count, pins, parent.grantId))).status, 403);

    const audit = (await db.admin.query("select operation,count(*)::int as n from crm_workspace_task_access_events where grant_id=$1 group by operation order by operation", [grantId])).rows;
    assert.deepEqual(audit, [{ operation: "CountOpenTasks", n: 3 }, { operation: "ReadTaskStatus", n: 1 }, { operation: "UpdateTaskStatus", n: 2 }]);
    const receipts = (await db.admin.query("select count(*)::int as n from crm_command_receipts where resource_id=$1", [edit])).rows[0].n;
    assert.equal(receipts, 1);
    await db.admin.query("update crm_workspace_task_access_grants set revoked_at=clock_timestamp() where id=$1", [grantId]);
    assert.equal((await invoke(requestBody("CountOpenTasks"))).status, 403);
    assert.equal((await invoke(change)).status, 403);
  });
  await t.test('separate Preview stage rejects non-LongFog and keeps original Production identity uniqueness',async()=>{
   const c=await owner!.connect();try{await c.query(`begin;grant create on schema public to ${meta};grant ${meta} to neondb_owner with admin false,inherit false,set true;set local role ${meta}`);await assert.rejects(c.query(await sql('evelyn_autonomous_preview_qa')),/AUTONOMOUS_PREVIEW_INSTALLER_BOUNDARY/);await c.query('rollback');
    await c.query(`begin;grant create on schema public to ${meta};grant ${meta} to neondb_owner with admin false,inherit false,set true;set local role ${meta};set local neon.project_id='long-fog-84900593';set local neon.branch_id='br-summer-mountain-bh7w67e3'`);await c.query(await sql('evelyn_autonomous_preview_qa'));await c.query(`reset role;revoke create on schema public from ${meta};revoke ${meta} from neondb_owner granted by current_user;commit`);
   }catch(e){await c.query('rollback');throw e;}finally{c.release();}
   await provision(registration());assert.deepEqual(await profile(),before);
  });
 }finally{await closeLocalTestPool();await owner?.end();await db.stop();}
});
