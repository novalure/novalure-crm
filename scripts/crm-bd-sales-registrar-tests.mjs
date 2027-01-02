// Standalone synthetic fixture. Always create an empty local cluster, never accept a DB URL.
import {createRequire} from "node:module";
import {createHash,randomBytes,randomUUID,generateKeyPairSync,sign,verify} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync,existsSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {createServer} from "node:net";
import assert from "node:assert/strict";
import {receiveSalesWork} from "../src/lib/crm-bd-sales.ts";
import {salesRegistrar} from "../src/lib/crm-bd-sales-registrar.ts";

const req=createRequire(resolve(process.argv[2]??".","package.json"));
const {Client}=req("pg");
const bin=join(resolve(process.argv[2]??"."),"node_modules/@embedded-postgres/windows-x64/native/bin");
const hash=v=>createHash("sha256").update(v).digest("hex");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const dir=mkdtempSync(join(tmpdir(),"sales-registrar-only-"));
const data=join(dir,"data");
const password=randomBytes(32).toString("hex");
const socket=createServer();
await new Promise(r=>socket.listen(0,"127.0.0.1",r));
const port=socket.address().port;
await new Promise(r=>socket.close(r));
function exec(name,args,input){
  const res=spawnSync(join(bin,name+".exe"),args,{stdio:name==="pg_ctl"?"ignore":"pipe",input,encoding:"utf8",timeout:35000,
    env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,PATH:bin+";"+process.env.SystemRoot+"\\System32"}});
  if(res.status!==0) throw Error(name+" "+res.status+" "+res.stderr?.replaceAll(password,"[redacted]").slice(-400));
}
const connect=async()=>{
  const client=new Client({user:"fixture_owner",host:"127.0.0.1",port,password,database:"postgres",
    ssl:false,connectionTimeoutMillis:4000,statement_timeout:5000});
  await client.connect();
  return client;
};
let admin,started=false;
try{
  const file=join(dir,"fixture-only");
  writeFileSync(file,password+"\n",{flag:"wx",mode:0o600});
  try {exec("initdb",["-D",data,"-U","fixture_owner","-A","scram-sha-256","--pwfile="+file,"-E","UTF8","--locale=C"]);}
  finally {unlinkSync(file);}
  exec("pg_ctl",["-D",data,"-l",join(dir,"server.log"),"-o","-p "+port+" -h 127.0.0.1","-w","-t","20","start"]);
  started=true;
  admin=await connect();
  const version=(await admin.query("show server_version")).rows[0].server_version;
  assert.match(version,/^18\./);
  await admin.query(`
    create table workspaces(id uuid primary key, operating_model text);
    create table projects(id uuid primary key,workspace_id uuid,data_classification text,status text);
    create table workspace_users(id uuid primary key,workspace_id uuid,status text,role text,product_role text);
    create table project_pipeline_permissions(workspace_id uuid,project_id uuid,user_id uuid,can_read bool,can_edit_deals bool);
    create table crm_autonomous_workloads(id uuid primary key,workspace_id uuid,actor_user_id uuid,identity_id text,
      environment text,custom_environment_id text,disabled bool,kill_switch_active bool,revoked_at timestamptz,not_before timestamptz,expires_at timestamptz);
    create table crm_autonomous_access_grants(id uuid primary key,workspace_id uuid,project_id uuid,source_id uuid,actor_user_id uuid,workload_id uuid,
      agent_id text,task_id uuid,delegation_public_key text,authority_class text,entity text,department_id text,contract_version text,lifecycle_mode text,delegation_kind text,parent_grant_id uuid,
      related_resources jsonb,read_fields text[],write_fields text[],scopes text[],disabled bool,revoked_at timestamptz,not_before timestamptz,expires_at timestamptz);
    create table tasks(id uuid primary key,workspace_id uuid,project_id uuid,owner_user_id uuid,metadata jsonb,title text,status text,
      data_classification text,data_purpose text,contact_id uuid,lead_id uuid,updated_at timestamptz default now());
    create role fixture_worker nologin;
    create role fixture_registrar nologin;
    grant create on database postgres to fixture_registrar;
    grant select on workspaces,projects,workspace_users,project_pipeline_permissions,
      crm_autonomous_workloads,crm_autonomous_access_grants,tasks to fixture_registrar;
    grant update(id) on workspaces,projects,workspace_users,crm_autonomous_workloads,crm_autonomous_access_grants to fixture_registrar;
    grant update(project_id) on project_pipeline_permissions to fixture_registrar;
    ${["crm_autonomous_workloads","crm_autonomous_access_grants"].map(t=>`
      alter table ${t} enable row level security;
      alter table ${t} force row level security;
      create policy tenant on ${t} to fixture_registrar using
        (workspace_id=current_setting('app.tenant_id')::uuid) with check(false);`).join("")}
    alter table tasks enable row level security;
    create policy task_scope on tasks for select to fixture_worker,fixture_registrar using
      (workspace_id=current_setting('app.tenant_id')::uuid and owner_user_id=current_setting('app.actor_id')::uuid);
    create policy task_insert on tasks for insert to fixture_worker with check
      (workspace_id=current_setting('app.tenant_id')::uuid and owner_user_id=current_setting('app.actor_id')::uuid);
    create policy task_lock on tasks for update to fixture_worker using
      (workspace_id=current_setting('app.tenant_id')::uuid and owner_user_id=current_setting('app.actor_id')::uuid) with check(false);
    begin; set local role fixture_registrar;`+readFileSync(new URL("../migrations/staged/bd_sales_registrar.sql",import.meta.url),"utf8")+`
    commit;
    grant usage on schema bd_sales_private to fixture_worker;
    grant execute on function bd_sales_private.begin_read(uuid,text,text,uuid,text,bigint),
      bd_sales_private.accept_once(uuid,uuid) to fixture_worker;
    grant select,insert,update(status) on tasks to fixture_worker;`);
  const delegatedTaskId=randomUUID();
  const delegationPublicKey=generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"}).toString("base64url");
  const [ws,proj,owner,workload,grant,source,ep,runtime,actor]=Array.from({length:9},()=>randomUUID());
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const fingerprint=hash(publicKey.export({format:"der",type:"spki"}));
  const approval=hash("synthetic approval");
  const key="bd:work:"+hash(JSON.stringify(["bd-v1",ws,ep,"construction"]));
  const request=(operation="Ensure")=>({contract:"bd-sales-v1",operation,challenge:randomUUID(),
    workspaceId:ws,evelynProjectId:ep,runtimeId:runtime,crmProjectId:proj,grantId:grant,identityId:workload,
    recipientId:owner,sourceId:source,requestId:key,workDigest:hash("synthetic"),revision:"a".repeat(40),crmRevision:"b".repeat(40)});
  await admin.query(`
    insert into workspaces values ('${ws}','novalure_internal');
    insert into projects values ('${proj}','${ws}','NOVALURE_INTERNAL','Aktiv');
    insert into workspace_users values ('${owner}','${ws}','active','agent','novalure_operator'),('${actor}','${ws}','active','agent','novalure_operator');
    insert into project_pipeline_permissions values ('${ws}','${proj}','${owner}',true,true);
    insert into crm_autonomous_workloads values ('${workload}','${ws}','${actor}','EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY','production',null,false,false,null,now(),null);
    insert into crm_autonomous_access_grants values ('${grant}','${ws}','${proj}','${source}','${owner}','${workload}',
      'sales.delegate','${delegatedTaskId}','${delegationPublicKey}','REAL_INTERNAL_OPERATIONS','Task','SALES','crm-autonomous-access-v2','CREATE','DEPARTMENT',null,'{}','{status}','{title}',
      '{crm.tasks.read,crm.tasks.create}',false,null,now(),now()+interval '1 hour');
    insert into bd_sales_private.claim values ('${ws}','${key}','${source}','${grant}','${workload}','${owner}','${proj}','${ep}','${runtime}',
      '${hash("synthetic")}','${"a".repeat(40)}','${"b".repeat(40)}','${fingerprint}','${approval}',now(),now()+interval '15 minutes',null,
      '${actor}','sales.delegate','${delegatedTaskId}','${delegationPublicKey}');`);
  // An otherwise identical legacy principal must never satisfy the SALES binding.
  if (process.argv[3] === "--identity-only") {
    await admin.query("begin");
    try {
      await admin.query("update crm_autonomous_workloads set identity_id=$1 where id=$2",["EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY",workload]);
      await admin.query("set local role fixture_worker");
      await admin.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[ws,owner]);
      const read=async()=> (await admin.query("select bd_sales_private.begin_read($1,$2,$3,$4,'Ensure',$5) as binding",
        [ws,key,approval,randomUUID(),Date.now()+60000])).rows[0].binding;
      assert.equal(await read(),null);
      await admin.query("reset role");
      await admin.query("update crm_autonomous_workloads set identity_id=$1 where id=$2",["EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY",workload]);
      await admin.query("set local role fixture_worker");
      assert.ok((await read()).auditReference);
    } finally { await admin.query("rollback"); }
    console.log("SALES_ONLY_IDENTITY_OK");
  } else if(process.argv[3]==="--expiry-only"){
    for(const table of ["crm_autonomous_access_grants","crm_autonomous_workloads"]){
      await admin.query("begin");
      try{
        await admin.query("update "+table+" set expires_at=clock_timestamp()+interval '750 milliseconds'");
        await admin.query("set local role fixture_worker");
        await admin.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[ws,owner]);
        const {binding}= (await admin.query("select bd_sales_private.begin_read($1,$2,$3,$4,'Ensure',$5) as binding",
          [ws,key,approval,randomUUID(),Date.now()+60000])).rows[0];
        assert.ok(binding.auditReference);
        await admin.query(`insert into tasks(id,workspace_id,project_id,owner_user_id,metadata,status,data_classification,data_purpose)
          values($1,$2,$3,$4,$5,'open','NOVALURE_INTERNAL','crm_sales')`,
          [source,ws,proj,owner,JSON.stringify({source:"bd-sales-v1",requestId:key,workDigest:hash("synthetic"),syntheticTest:false,externalEffect:false})]);
        const accept=async()=>(await admin.query("select bd_sales_private.accept_once($1,$2) as id",
          [source,binding.auditReference])).rows[0].id;
        await admin.query("savepoint still_valid");
        assert.equal(await accept(),source);
        await admin.query("rollback to still_valid");
        await admin.query("select pg_sleep(0.8)");
        assert.equal(await accept(),null);
      }finally{await admin.query("rollback");}
    }
    console.log({version,acceptedBeforeExpiry:2,deniedAfterExpiry:2});
  }else{
  const connectionIds=new Set();
  let delayCommit=false;
  let reachedCommit=false;
  const make=(signer=async bytes=>sign(null,bytes,privateKey),overrides={})=>salesRegistrar({
    publicKey,signReceipt:signer,
    verifyOriginal:async()=>({approvalDigest:approval,expiresAt:Date.now()+60000,source:"BUSINESS_DEVELOPMENT",
      recipient:"SALES",theme:"construction",origin:"DAILY_RESEARCH",classification:"NOVALURE_INTERNAL",syntheticTest:false,
      workloadActorId:actor,agentId:'sales.delegate',delegatedTaskId,delegationPublicKey,...overrides}),
    async transaction(fn){
      const db=await connect();
      connectionIds.add(db.processID);
      try{
        await db.query("begin; set local role fixture_worker");
        await db.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)",[ws,owner]);
        const out=await fn({queryOne:async(sql,args)=>(await db.query(sql,args)).rows[0]??null});
        if(delayCommit)await db.query("select pg_sleep(0.9)");
        reachedCommit=true;
        assert.equal((await db.query("commit")).command,"COMMIT");
        return out;
      } catch(err){await db.query("rollback");throw err;}
      finally{await db.end();}
    }
  });
  const count=async table=>(await admin.query("select count(*)::int as n from "+table)).rows[0].n;
  if(process.argv[3]==="--commit-only"){
    const counts=async()=>[await count("tasks"),await count("bd_sales_private.acceptance"),await count("bd_sales_private.audit")];
    const expired=async (op,overrides)=>{
      reachedCommit=false;
      delayCommit=true;
      try{
        await assert.rejects(receiveSalesWork(make(undefined,overrides),request(op)),/BD_SALES_COMMIT_EXPIRED/);
        assert.equal(reachedCommit,true);
      }finally{delayCommit=false;}
    };
    await admin.query("update crm_autonomous_access_grants set expires_at=clock_timestamp()+interval '750 milliseconds'");
    await expired("Ensure",{});
    assert.deepEqual(await counts(),[0,0,0]);
    await admin.query("update crm_autonomous_access_grants set expires_at=clock_timestamp()+interval '1 hour'");
    await expired("Ensure",{expiresAt:Date.now()+750});
    assert.deepEqual(await counts(),[0,0,0]);
    const created=await receiveSalesWork(make(),request());
    assert.equal(created.taskId,source);
    await admin.query("update crm_autonomous_workloads set expires_at=clock_timestamp()+interval '750 milliseconds'");
    await expired("Read",{});
    assert.deepEqual(await counts(),[1,1,1]);
    await admin.query("update crm_autonomous_workloads set expires_at=null");
    const read=await receiveSalesWork(make(),request("Read"));
    assert.equal(read.taskId,created.taskId);
    assert.deepEqual(await counts(),[1,1,2]);
    console.log({version,expiredAtCommit:3,accepted:1,committedAudits:2});
  }else{
  const reject=q=>assert.rejects(receiveSalesWork(make(),q),/BD_SALES_UNAVAILABLE/);
  for(const sql of ["select * from bd_sales_private.claim","insert into bd_sales_private.audit default values",
    "update crm_autonomous_access_grants set disabled=true","truncate bd_sales_private.claim cascade"]){
    await admin.query("begin; set local role fixture_worker");
    try{await assert.rejects(admin.query(sql),{code:"42501"});}finally{await admin.query("rollback");}
  }
  for(const table of ["claim","audit","acceptance"])
    await assert.rejects(admin.query("truncate bd_sales_private."+table+" cascade"),/BD_SALES_IMMUTABLE/);
  for(const drift of [{workloadActorId:owner},{agentId:"other"},{delegatedTaskId:randomUUID()},
    {delegationPublicKey:publicKey.export({format:"der",type:"spki"}).toString("base64url")}])
    await assert.rejects(receiveSalesWork(make(undefined,drift),request()),/BD_SALES_UNAVAILABLE/);
  await admin.query("update crm_autonomous_workloads set actor_user_id=$1",[owner]);
  await reject(request());
  await admin.query("update crm_autonomous_workloads set actor_user_id=$1",[actor]);
  for(const [field,original,changed] of [["agent_id","sales.delegate","other"],["task_id",delegatedTaskId,randomUUID()],
    ["delegation_public_key",delegationPublicKey,publicKey.export({format:"der",type:"spki"}).toString("base64url")]]){
    const update="update crm_autonomous_access_grants set "+field+"=$1";
    await admin.query(update,[changed]);
    await reject(request());
    await admin.query(update,[original]);
  }
  await assert.rejects(receiveSalesWork(make(async()=>Buffer.alloc(64)),request()),/BD_SALES_UNAVAILABLE/);
  for(const name of ["tasks","bd_sales_private.audit","bd_sales_private.acceptance"])assert.equal(await count(name),0);
  await admin.query("update project_pipeline_permissions set can_edit_deals=false");
  await reject(request());
  await admin.query("update project_pipeline_permissions set can_edit_deals=true");
  const first=request();
  let entered;
  const ready=new Promise(r=>{entered=r;});
  let unblock;
  const gate=new Promise(r=>{unblock=r;});
  const slow=receiveSalesWork(make(async b=>{entered();await gate;return sign(null,b,privateKey);}),first);
  await Promise.race([ready,slow]);
  const second=receiveSalesWork(make(),request());
  try{
    let waits=false;
    for(let i=0;i<60&&!waits;i++){
      waits=(await admin.query("select exists(select 1 from pg_stat_activity where wait_event_type='Lock' and datname=current_database()) as blocked")).rows[0].blocked;
      if(!waits)await pause(25);
    }
    assert.ok(waits);
  }finally{unblock();}
  await Promise.all([slow,second]);
  assert.equal(await count("tasks"),1);
  assert.equal(await count("bd_sales_private.acceptance"),1);
  await reject(first);
  const {signature,...body}=await receiveSalesWork(make(),request("Read"));
  assert.equal(body.taskId,source);
  assert.ok(verify(null,Buffer.from(JSON.stringify(body,Object.keys(body).sort())),publicKey,Buffer.from(signature,"base64url")));
  assert.equal(await count("bd_sales_private.audit"),3);
  await assert.rejects(admin.query("delete from bd_sales_private.acceptance"),/BD_SALES_IMMUTABLE/);
  await admin.query("delete from tasks");
  await reject(request());
  assert.equal(await count("tasks"),0);
  await admin.query("update bd_sales_private.claim set revoked_at=now()");
  await assert.rejects(admin.query("update bd_sales_private.claim set revoked_at=null"),/BD_SALES_IMMUTABLE/);
  console.log({version,connections:connectionIds.size,locked:true,accepted:1,audits:3,deletedRecreated:false});
  }
  }
}finally{
  await admin?.end();
  if(started)exec("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
  if(!existsSync(join(data,"postmaster.pid")) && dir.startsWith(join(tmpdir(),"sales-registrar-only-")))rmSync(dir,{recursive:true,force:true});
}
