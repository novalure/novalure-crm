import assert from "node:assert/strict";
import test from "node:test";
import type {PoolClient} from "@neondatabase/serverless";
import type {AppSession} from "../src/lib/auth/session";
import {getBookingStatus} from "../src/lib/booking/service";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const session={authenticated:true,source:"cookie",workspaceId:id(1),userId:id(2),role:"owner",productRole:"platform_admin"} as AppSession;

test("pilot status preserves UNKNOWN without cleanup, provider lookup or event adoption",async()=>{
  const statements:string[]=[],row={id:id(3),state:"uncertain",operationId:id(4),provider:"microsoft",providerEventId:null};
  let release!:()=>void,entered!:()=>void,providerCalls=0;
  const waiting=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
  const client={query:async(sql:string,args:unknown[]=[])=>{
    statements.push(sql);
    if(sql.includes("runtime_role.rolsuper"))return {rows:[{safe:true}]};
    if(sql.includes("set_config('app.tenant_id'"))return {rows:[{workspaceId:args[0],actorId:args[1]}]};
    if(sql.includes("crm_lock_active_member"))return {rows:[{role:"owner",productRole:"platform_admin",operatingModel:"novalure_internal",authIdentityId:null}]};
    if(sql.includes("booking_actor_allowed"))return {rows:[{allowed:true}]};
    if(sql.includes("from booking_reservations where id=")){entered();await waiting;return {rows:[row]};}
    return {rows:[],command:sql==="commit"?"COMMIT":undefined};
  },release:()=>undefined} as unknown as PoolClient;
  const options={pool:{connect:async()=>client},secretariatPilotSessionId:id(5),
    providerFactory:async()=>{providerCalls++;throw new Error("unexpected provider");},
    connectionResolver:async()=>{providerCalls++;throw new Error("unexpected connection");}};
  const pending=getBookingStatus(session,row.id,options);await ready;
  options.secretariatPilotSessionId=undefined as unknown as string;release();
  assert.equal((await pending).state,"uncertain");assert.equal(providerCalls,0);
  assert.equal(statements.some(sql=>/update\s+booking_reservations/i.test(sql)),false);
  assert.equal(statements.at(-1),"commit");
});
