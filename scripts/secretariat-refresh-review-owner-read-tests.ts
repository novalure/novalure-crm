import assert from "node:assert/strict";
import test from "node:test";
import type {PoolClient} from "@neondatabase/serverless";
import type {AppSession} from "../src/lib/auth/session";
import {runWithTenantTransaction} from "../src/lib/db/transaction-context";
import type {TenantTransaction} from "../src/lib/db/tenant-client";
import {readSecretariatRefreshReviewList} from "../src/lib/booking/secretariat-refresh-review-owner-read";
import {GET} from "../src/app/api/internal/secretariat-refresh-review/route";
import {protectRefreshReviewResponse} from "../src/lib/booking/secretariat-refresh-review-response";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const session={authenticated:true,source:"cookie",role:"owner",workspaceId:id(1),userId:id(2),authIdentityId:id(3),authSessionId:id(4)} as AppSession;
const item={taskId:id(5),workspaceId:id(1),ownerUserId:id(2),connectionId:id(6),refreshAttemptId:id(7),
  purpose:"secretariat_booking_refresh_review",status:"open",createdAt:"2026-12-11T12:00:00.000Z"};
const envelope={items:[item],validUntil:"2026-12-11T12:30:00.000Z"};
function fixture(value:unknown=envelope,clock?:"before"|"after",commit?:"lost"|"missing") {
  const statements:string[]=[],args:unknown[][]=[];let calls=0;
  const client={query:async(sql:string,params:unknown[]=[])=>{
    statements.push(sql);
    if(sql.includes("runtime_role.rolsuper"))return {rows:[{safe:true}]};
    if(sql.includes("set_config('app.tenant_id'"))return {rows:[{workspaceId:params[0],actorId:params[1]}]};
    if(sql.includes("crm_lock_active_member"))return {rows:[{role:"owner",productRole:"platform_admin",operatingModel:"novalure_internal",authIdentityId:session.authIdentityId}]};
    if(sql.includes("crm_lock_active_session"))return {rows:[{active:true}]};
    if(sql.includes("crm_booking_refresh_owner_list_envelope")){args.push(params);return {rows:[{envelope:value}]};}
    if(sql.includes("clock_timestamp() <")){calls++;return {rows:[{valid:clock==="before"?false:clock==="after"?calls===1:true}]};}
    if(sql==="commit"&&commit==="lost")throw new Error("synthetic commit failure");
    return {rows:[],command:sql==="commit"&&commit!=="missing"?"COMMIT":undefined};
  },release:()=>{}} as unknown as PoolClient;
  return {pool:{connect:async()=>client},statements,args};
}
test("DB rows and empty list return only after deadline checked commit",async()=>{
  for(const rows of [[item],[]]){
    const f=fixture({...envelope,items:rows});
    const result=await readSecretariatRefreshReviewList(session,f);
    assert.deepEqual(result,rows);assert.ok(Object.isFrozen(result));assert.ok(f.statements.includes("commit"));
    assert.equal(f.statements.filter(s=>s.includes("clock_timestamp() <")).length,2);
    assert.deepEqual(f.args,[[session.workspaceId,session.userId,session.authSessionId]]);
    assert.equal(JSON.stringify(result).includes("validUntil"),false);
  }
});
test("rejects expired, unconfirmed, malformed or foreign results",async()=>{
  for(const f of [fixture(envelope,"before"),fixture(envelope,"after"),fixture(envelope,undefined,"lost"),
    fixture(envelope,undefined,"missing"),fixture({items:[]}),fixture({...envelope,items:[{...item,ownerUserId:id(9)}]}),
    fixture({...envelope,items:[item,item]}),fixture({...envelope,items:[{...item,title:"injected"}]})]){
    await assert.rejects(readSecretariatRefreshReviewList(session,f),{code:"SECRETARIAT_REFRESH_REVIEW_UNAVAILABLE"});
  }
});
test("rejects non-cookie sessions and nested transactions before SQL",async()=>{
  for(const bad of [{...session,source:"headers"},{...session,authenticated:false},{...session,authSessionId:undefined}]){
    const f=fixture();await assert.rejects(readSecretariatRefreshReviewList(bad as AppSession,f));assert.equal(f.statements.length,0);
  }
  const f=fixture();await runWithTenantTransaction({workspaceId:session.workspaceId,actorId:session.userId},{} as TenantTransaction,()=>
    assert.rejects(readSecretariatRefreshReviewList(session,f)));assert.equal(f.statements.length,0);
});
test("prepared route is closed and no-store",async()=>{
  const response=await GET(new Request("https://example.invalid/api/internal/secretariat-refresh-review"));
  assert.equal(response.status,404);assert.match(response.headers.get("cache-control")??"",/no-store/);
  assert.equal(response.headers.get("vary"),"Cookie");assert.deepEqual(await response.json(),{error:"Not found"});
});
test("session resolver exceptions and auth responses stay no-store without error details",async()=>{
  for(const action of [async()=>{throw new Error("sensitive synthetic error");},async()=>new Response("denied",{status:401})]){
    const response=await protectRefreshReviewResponse(action);
    assert.match(response.headers.get("cache-control")??"",/no-store/);assert.equal(response.headers.get("vary"),"Cookie");
    assert.doesNotMatch(await response.text(),/sensitive synthetic error/);
  }
});
