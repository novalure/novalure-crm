import { test } from "node:test";
import { registerHooks } from "node:module";
import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";

// Standalone node process. Exercise the route, issuer and private registrar
// against synthetic sessions and dedicated transaction doubles. No DB driver.
const lib = name => new URL("../src/lib/db/" + name + ".ts", import.meta.url).href;
const fake = code => "data:text/javascript," + encodeURIComponent(code);
const command = fake(`
  export const assertCrmUuid = s => { if (!/^[0-9a-f-]{36}$/.test(s)) throw Error(); return s };
  export class CrmCommandError extends Error {}
  export const crmCommandErrorResponse = () => new Response(null,{status:403});
  export const crmRequestMetadata = () => ({correlationId:fixture.correlationId});
  export const withCrmCommandPreflight = (session,cmd,fn) => fn(fixture.tx,session);
  export async function executeCrmCommand(session,cmd,fn) {
    const data = await fn(fixture.tx,{...session,session,actorId:session.userId,projectId:cmd.projectId,
      commandId:fixture.id,auditReference:fixture.audit,correlationId:cmd.correlationId,dataClassification:"NOVALURE_INTERNAL"});
    fixture.data=data;
    return {data,commandId:fixture.id};
  }
`);
const mapping = new Map([
  ["server-only",fake("")],["../crm-command",command],["@/lib/crm-command",command],
  ["@/lib/auth/app-origin",fake('export const getTrustedAppOrigin = () => "https://crm.invalid"')],
  ["@/lib/auth/session",fake('export const resolveWorkspaceScopedSession = () => ({ok:true,session:fixture.session})')],
  ["./bd-sales-mandate",lib("bd-sales-mandate")],["@/lib/db/bd-sales-mandate",lib("bd-sales-mandate")],
  ["@/lib/db/bd-sales-owner",lib("bd-sales-owner")],
]);
const hooks=registerHooks({resolve(name,context,next) {
  return mapping.has(name) ? {shortCircuit:true,url:mapping.get(name)} : next(name,context);
}});
const {scope,registerAuthorizedPairMandate:register}=await import(lib("bd-sales-mandate"));
const {POST}=await import("../src/app/api/settings/access/bd-sales-mandate/route.ts");
hooks.deregister();
Object.assign(process.env,{VERCEL_ENV:"production",VERCEL_PROJECT_ID:"prj_R32Okl6AHijTohvuKmryuTLjWMsk",
  CRM_BD_SALES_MANDATE_ENABLED:"1"});

async function scenario(mode) {
  const f=globalThis.fixture={id:randomUUID(),audit:randomUUID(),correlationId:randomUUID(),
    session:{source:"cookie",role:"owner",userId:randomUUID(),authSessionId:randomUUID(),
      authIdentityId:randomUUID(),workspaceId:scope.workspaceId},
    tx:{async query(){},async queryOne(sql){
      if(sql.includes("bd_sales_lock_owner_session"))return mode==="no-mfa"?null:{issued:new Date()};
      if(sql.includes("from crm_command_receipts"))return null;
      return {};
    }}};
  const response=await POST(new Request("https://crm.invalid/api/settings/access/bd-sales-mandate?workspaceId="+scope.workspaceId,{
    method:"POST",headers:{origin:"https://crm.invalid","sec-fetch-site":"same-origin","content-type":"application/json",
      "x-novalure-expected-actor":f.session.userId},body:JSON.stringify({decision:"APPROVE",operation:scope.operation,
        approvalMode:mode==="old-client"?undefined:"crm-owner-mfa-v1",projectId:scope.projectId,
        validUntil:new Date(Date.now()+60000).toISOString()})}));
  if(mode==="old-client"||mode==="no-mfa")return assert.equal(response.status,403);
  assert.equal(response.status,200);
  const receipt=await response.json();
  if(mode==="old-original"){
    const obj=JSON.parse(f.data.original);
    delete obj.scope.approvalMode;
    f.data.original=JSON.stringify(obj);
    receipt.originalDigest=f.data.originalDigest=createHash("sha256").update(f.data.original).digest("hex");
  }
  const events=[];
  let n=0, checks=0;
  function connection(name){
    return {
      async command(sql){
        if(sql==="commit"){
          events.push(name);
          if((mode==="observer-loss" && name==="observer") || (mode==="lost-ack" && name==="writer"))throw Error();
        }
        return sql.split(" ")[0].toUpperCase();
      },
      destroy(){events.push(name+"-end");},
      async query(sql,args){
        const row=x=>({rows:[x]});
        if(sql.includes("session_user::regrole"))return name==="observer"&&mode!=="same-role"?
          row({login:"3",role_id:"4"}):row({login:"1",role_id:"2"});
        if(sql.includes("pg_current_xact_id()::text as xid"))return row({xid:++checks===3&&mode==="guard-loss"?"52":"51"});
        if(sql.includes("lock_original")){
          if(args[1]!==f.session.userId)return {rows:[]};
          return row({original:f.data.original,digest:f.data.originalDigest,session_digest:f.data.sessionDigest,
            audit:f.audit,correlation:f.correlationId});
        }
        if(sql.includes("insert into bd_sales_private.mandate_readback")){
          assert.equal(name,"guard");
          assert.deepEqual(events.slice(-2),["observer","observer-end"]);
          assert.equal(args[0],"51");
          events.push("seal");
          return mode==="seal-expired"?{rows:[]}:row({});
        }
        if(sql.includes("insert into bd_sales_private.actor_mandate")){
          assert.equal(args[7],"51");
          events.push("insert");return row({matched:true});
        }
        if(sql.includes("transaction_read_only")||sql.includes("select 1 from bd_sales_private.actor_mandate"))return row({});
        throw Error("unexpected query");
      },
    };
  }
  const ports={ownerActor:mode==="foreign"?randomUUID():f.session.userId,signal:new AbortController().signal,
    registrar:async()=>connection(n++?"writer":"guard"),observer:async()=>connection("observer")};
  if(mode==="ok"){
    assert.equal((await register(ports,receipt)).status,"MANDATE_READ_BACK");
    assert.deepEqual(events,["insert","writer","writer-end","observer","observer-end","seal","guard","guard-end"]);
  }else{
    const before=["old-original","foreign"].includes(mode);
    await assert.rejects(register(ports,receipt),before?/MANDATE_UNAVAILABLE/:/RECONCILE_ONLY/);
    assert.equal(events.filter(x=>x==="insert").length,before?0:1);
    assert.equal(events.includes("guard"),false);
    assert.equal(events.includes("seal"),mode==="seal-expired");
    if(mode==="lost-ack")assert.equal(events.includes("observer-end"),false);
  }
}
for(const mode of ["ok","old-client","no-mfa","old-original","foreign","guard-loss","lost-ack","same-role","observer-loss","seal-expired"])
  test("single owner authorization "+mode,()=>scenario(mode));
