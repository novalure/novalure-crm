import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AppSession } from "../src/lib/auth/session";

const moduleUrl=(name:string)=>pathToFileURL(resolve("src/lib",name)).href;
const id="00000000-0000-4000-8000-000000000001";
const row={id,provider:"microsoft",kind:"teams",state:"held",secretariatMessagePolicy:"outlook_only",
  recipientEmail:"test@example.invalid",connectionId:id,calendarId:"fixture",connectionRevision:1,expiresAt:"2099-12-01T10:00:00Z"};
let outcome:"missing"|"denied"|"unknown"="missing";
let reads=0, gates=0;
mock.module(moduleUrl("booking/repository.ts"),{namedExports:{
  withBookingTransaction:async(session:unknown,run:(tx:unknown,s:unknown)=>unknown)=>run({},session),
  readBooking:async()=>{reads++;return row;},
  expireBookingHolds:async()=>{throw Error("unexpected bulk expiration before pilot authorization");}
}});
mock.module(moduleUrl("db/tenant-client.ts"),{namedExports:{
  withTenantTransaction:async(_scope:unknown,run:(tx:unknown)=>unknown)=>run({queryOne:async(sql:string)=>{
    assert.match(sql,/select public\.crm_secretariat_confirm_refresh_open/);gates++;
    if(outcome==="unknown")return {allowed:false};
    throw Object.assign(Error("database details"),{code:outcome==="missing"?"42883":"42501"});
  }})
}});

test("confirmBooking stops before credential or network access on missing, denied or unresolved refresh guard",async()=>{
  const {confirmBooking}=await import("../src/lib/booking/service");
  const session={workspaceId:id,userId:id} as AppSession;
  const previous={mode:process.env.NODE_ENV,engine:process.env.BOOKING_ENGINE_ENABLED};
  assert.ok(!process.env.VERCEL_ENV && process.env.BOOKING_PRODUCTION_ENABLED!=="1");
  Object.assign(process.env,{NODE_ENV:"test",BOOKING_ENGINE_ENABLED:"1"});
  const network=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("unexpected network");};
  try{
    for(const state of ["missing","denied","unknown"] as const){
      outcome=state;
      await assert.rejects(confirmBooking(session,id,{secretariatPilotSessionId:id}),
        {code:state==="unknown"?"calendar_refresh_reconciliation_required":"calendar_refresh_guard_unavailable"});
    }
    assert.equal(reads,3);assert.equal(gates,3);assert.equal(calls,0);
  }finally{
    globalThis.fetch=network;
    for(const [key,value] of [["NODE_ENV",previous.mode],["BOOKING_ENGINE_ENABLED",previous.engine]] as const){
      if(value===undefined)delete process.env[key];else Object.assign(process.env,{[key]:value});
    }
  }
});
