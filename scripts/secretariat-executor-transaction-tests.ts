import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "@neondatabase/serverless";
import { isSecretariatExecutorTargetUrl, withSecretariatExecutorTransaction, type SecretariatExecutorTransaction } from "../src/lib/booking/secretariat-executor-transaction";

const grant="00000000-0000-4000-8000-000000000001", nonce="00000000-0000-4000-8000-000000000002", digest="a".repeat(64);
function fixture(safe=true, failSql="", targetSafe=true) {
  const statements:string[]=[];let released=0,destroyed=false;
  const client={query:async(sql:string)=>{
    statements.push(sql);
    if(sql.includes("as safe"))return {rows:[{safe:sql.includes("current_database()=$1")?targetSafe:safe}]};
    if(sql.includes(failSql)&&failSql)throw new Error("private database details");
    if(sql.includes("lock_transport"))return {rows:[{key:null}]};
    if(sql.includes("consume_nonce"))return {rows:[{accepted:false}]};
    return {rows:[],command:sql==="commit"?"COMMIT":undefined};
  },release:(destroy?:boolean)=>{released++;destroyed=!!destroy;}} as unknown as PoolClient;
  return {pool:{connect:async()=>client},databaseName:"synthetic",statements,get released(){return released;},get destroyed(){return destroyed;}};
}
const mutableTestEnv:Record<string,string|undefined>=process.env;
const originalNodeEnv=mutableTestEnv.NODE_ENV,originalVercel=process.env.VERCEL_ENV;
mutableTestEnv.NODE_ENV="test";delete process.env.VERCEL_ENV;
test.after(()=>{if(originalNodeEnv===undefined)delete mutableTestEnv.NODE_ENV;else mutableTestEnv.NODE_ENV=originalNodeEnv;
  if(originalVercel===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=originalVercel;});

test("unsafe executor identity fails before transaction and callback",async()=>{
  const f=fixture(false);let called=false;
  await assert.rejects(withSecretariatExecutorTransaction(async()=>{called=true;},f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(called,false);assert.equal(f.statements.includes("begin"),false);assert.equal(f.released,1);
});

test("executor URL admits only the pinned target and safe connection parameters",()=>{
  const url="postgresql://novalure_secretariat_booking_executor:synthetic@ep-wandering-union-alem0781-pooler.c-3.eu-central-1.aws.neon.tech/neondb?sslmode=require";
  assert.equal(isSecretariatExecutorTargetUrl(url),true);
  for(const changed of [url.replace("wandering-union","other-target"),url.replace("booking_executor","booking_other"),
    url.replace("/neondb?","/other?"),url.replace("sslmode=require","sslmode=disable"),`${url}&sslmode=require`,
    `${url}&options=-c%20neon.branch_id%3Dforged`,`${url}&channel_binding=disable`,`${url}#fragment`])
    assert.equal(isSecretariatExecutorTargetUrl(changed),false);
});

test("fixed transport methods use one transaction and staged denial remains false",async()=>{
  const f=fixture();let captured:SecretariatExecutorTransaction|undefined;
  await withSecretariatExecutorTransaction(async tx=>{
    captured=tx;assert.equal(await tx.lockTransport(grant,digest),null);
    assert.equal(await tx.consumeNonce(grant,digest,digest,nonce,1_796_980_000),false);
  },f);
  assert.equal(f.statements.filter(sql=>sql==="begin").length,1);
  assert.equal(f.statements.filter(sql=>sql==="commit").length,1);assert.equal(f.released,1);
  await assert.rejects(captured!.lockTransport(grant,digest),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
});

test("target drift before commit rolls back the transaction",async()=>{
  const f=fixture(true,"",false);
  await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(f.statements.includes("commit"),false);assert.equal(f.statements.includes("rollback"),true);
});

test("SQL failure rolls back even if caller catches it, without exposing errors",async()=>{
  const f=fixture(true,"consume_nonce");
  await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
    await tx.consumeNonce(grant,digest,digest,nonce,1_796_980_000).catch(()=>undefined);
  },f),error=>error instanceof Error&&error.message==="SECRETARIAT_EXECUTOR_UNAVAILABLE");
  assert.equal(f.statements.includes("rollback"),true);assert.equal(f.statements.includes("commit"),false);
});

test("a lost commit acknowledgement is unknown and the connection is discarded",async()=>{
  const f=fixture(true,"commit");
  await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,f),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  assert.equal(f.destroyed,true);assert.equal(f.released,1);
});

test("a commit without an explicit COMMIT acknowledgement is unknown",async()=>{
  let destroyed=false;
  const client={query:async(sql:string)=>sql.includes("as safe")?{rows:[{safe:true}]}:{rows:[]},
    release:(value:boolean)=>{destroyed=value;}} as unknown as PoolClient;
  await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,{pool:{connect:async()=>client},databaseName:"synthetic"}),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  assert.equal(destroyed,true);
});

test("an unawaited failing statement prevents commit",async()=>{
  const f=fixture(true,"consume_nonce");
  await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
    void tx.consumeNonce(grant,digest,digest,nonce,1_796_980_000).catch(()=>undefined);
  },f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(f.statements.includes("commit"),false);assert.equal(f.statements.includes("rollback"),true);
});

test("the total deadline closes an idle transaction and invalidates its methods",async()=>{
  const f=fixture();let captured:SecretariatExecutorTransaction|undefined;
  await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
    captured=tx;await new Promise<void>(()=>undefined);
  },{...f,timeoutMs:20}),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(f.destroyed,true);assert.equal(f.released,1);
  await assert.rejects(captured!.lockTransport(grant,digest),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
});

test("a connection arriving after checkout timeout is discarded",async()=>{
  let resolve!: (client:PoolClient)=>void, destroyed=false;
  const late=new Promise<PoolClient>(done=>{resolve=done;});
  const pool={connect:()=>late};
  await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,{pool,databaseName:"synthetic",timeoutMs:20}),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  resolve({release:(value:boolean)=>{destroyed=value;}} as unknown as PoolClient);
  await new Promise<void>(done=>setTimeout(done,0));assert.equal(destroyed,true);
});

test("a stalled role preflight closes the connection at the deadline",async()=>{
  let destroyed=false;
  const client={query:async()=>new Promise(()=>undefined),release:(value:boolean)=>{destroyed=value;}} as unknown as PoolClient;
  await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,{pool:{connect:async()=>client},databaseName:"synthetic",timeoutMs:20}),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(destroyed,true);
});

test("a delayed successful SQL response cannot escape after the total deadline",async()=>{
  let resolve!: (value:unknown)=>void, lateResult:Promise<string>|undefined, destroyed=false;
  const delayed=new Promise(resolveValue=>{resolve=resolveValue;});
  const client={query:async(sql:string)=>{
    if(sql.includes("as safe"))return {rows:[{safe:true}]};
    if(sql.includes("lock_transport"))return delayed;
    return {rows:[]};
  },release:(value:boolean)=>{destroyed=value;}} as unknown as PoolClient;
  await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
    lateResult=tx.lockTransport(grant,digest).then(()=>"unexpected success",error=>error.message);
    await lateResult;
  },{pool:{connect:async()=>client},databaseName:"synthetic",timeoutMs:20}),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(destroyed,true);
  resolve({rows:[{key:"a".repeat(59)}]});
  assert.equal(await lateResult,"SECRETARIAT_EXECUTOR_UNAVAILABLE");
});

test("pool injection is rejected outside isolated test runtime",async()=>{
  const f=fixture(),before=process.env.VERCEL_ENV;process.env.VERCEL_ENV="production";
  try {await assert.rejects(withSecretariatExecutorTransaction(async()=>undefined,f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);assert.equal(f.released,0);}
  finally {if(before===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=before;}
});
