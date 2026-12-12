import assert from "node:assert/strict";
import {mock,test} from "node:test";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import type {AppSession} from "../src/lib/auth/session";

const moduleUrl=(name:string)=>pathToFileURL(resolve("src/lib",name)).href;
const id="00000000-0000-4000-8000-000000000001";
const binding={sessionId:id,bookingId:id,recipientEmail:"test@example.invalid",connectionId:id,calendarId:"fixture",revision:1};
const calendar={id:"fixture",name:"Fixture",canWrite:true,canRead:true,protectedReadOnly:false,teamsSupported:true,meetSupported:false};
const row={id,userId:id,provider:"microsoft",status:"connected",accountId:id,accountLabel:null,
  encryptedTokens:"",expiresAt:"2000-01-01T00:00:00Z",scopes:[],calendars:[calendar],writeCalendarId:"fixture",conflictCalendarIds:[],revision:1};
const scope={workspaceId:id,actorId:id};
let phase:"none"|"pending"|"resolved"="none", failSave=true, microsoft=0,starts=0;
mock.module(moduleUrl("booking/secretariat-executor-transaction.ts"),{namedExports:{
  startSecretariatRefresh:async()=>{assert.equal(phase,"none");phase="pending";starts++;return {status:"CREATED",attemptId:id};}
}});
mock.module(moduleUrl("booking/repository.ts"),{namedExports:{
  withBookingTransaction:async(session:unknown,run:(tx:unknown,s:unknown)=>unknown)=>run({},session),
  readBooking:async()=>({id,provider:"microsoft",kind:"teams",state:"held",secretariatMessagePolicy:"outlook_only",recipientEmail:binding.recipientEmail,
    connectionId:id,connectionRevision:1,calendarId:"fixture",expiresAt:"2099-12-01T10:00:00Z"})
}});
mock.module(moduleUrl("db/tenant-client.ts"),{namedExports:{
  withTenantTransaction:async(_scope:unknown,run:(tx:unknown)=>unknown)=>{
    const staged={...row};let resolved=false;
    const value=await run({queryOne:async(sql:string,args:unknown[])=>{
      if(sql.includes("crm_secretariat_confirm_refresh_open"))return {allowed:phase!=="pending"};
      if(sql.includes("crm_secretariat_refresh_rotation")){
        assert.equal(phase,"pending");if(sql.includes(",true)"))resolved=true;return {allowed:true};
      }
      if(sql.startsWith("select ")&&sql.includes("from booking_calendar_connections"))return staged;
      if(sql.startsWith("update booking_calendar_connections")){
        if(failSave)throw Error("synthetic save failure");
        staged.encryptedTokens=String(args[3]);staged.expiresAt=String(args[4]);return staged;
      }
      throw Error("unexpected query");
    },execute:async(sql:string)=>{assert.match(sql,/insert into audit_logs/);}});
    Object.assign(row,staged);if(resolved)phase="resolved";return value;
  }
}});

test("an acknowledged pilot refresh survives a later save failure; confirm cannot repeat the provider request",async()=>{
  const {getConfirmedBookingAccess,encryptBookingTokens}=await import("../src/lib/booking/connections");
  const {confirmBooking}=await import("../src/lib/booking/service");
  const env={NODE_ENV:"test",BOOKING_ENGINE_ENABLED:"1",OAUTH_TOKEN_ENCRYPTION_KEY:"synthetic".repeat(5),
    SECRETARIAT_BOOKING_CONNECTION_ID:id,MICROSOFT_CLIENT_ID:"fixture",MICROSOFT_CLIENT_SECRET:"fixture"};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));const network=globalThis.fetch;
  assert.ok(!process.env.VERCEL_ENV && process.env.BOOKING_PRODUCTION_ENABLED!=="1");
  try{
    Object.assign(process.env,env);
    row.encryptedTokens=encryptBookingTokens(scope,"microsoft",{accessToken:"old",refreshToken:"fixture"});
    globalThis.fetch=async(url)=>{assert.equal(new URL(String(url)).host,"login.microsoftonline.com");assert.equal(phase,"pending");
      microsoft++;return Response.json({access_token:"new",refresh_token:"fixture2",expires_in:3600});};
    const auth={request:new Request("https://example.invalid"),proof:"fixture",signature:"fixture",
      start:{action:"refresh_start",body:{startGrantId:id,refreshAttemptId:id,connectionId:id,connectionRevision:1}}};
    const session={workspaceId:id,userId:id} as AppSession;
    await assert.rejects(confirmBooking(session,id,{secretariatPilotSessionId:id,secretariatRefreshAuthorization:auth}),/synthetic save failure/);
    assert.equal(phase,"pending");assert.equal(microsoft,1);
    await assert.rejects(confirmBooking(session,id,{secretariatPilotSessionId:id,secretariatRefreshAuthorization:auth}),{code:"calendar_refresh_reconciliation_required"});
    assert.equal(starts,1);assert.equal(microsoft,1);
    // Independent successful outcome from the same initial binding.
    phase="none";failSave=false;
    assert.equal((await getConfirmedBookingAccess(scope,binding,auth)).accessToken,"new");
    assert.equal(phase,"resolved");assert.equal(microsoft,2);
    assert.equal((await getConfirmedBookingAccess(scope,binding)).accessToken,"new");assert.equal(microsoft,2);
  }finally{globalThis.fetch=network;for(const [key,value] of Object.entries(previous)){
    if(value===undefined)delete process.env[key];else process.env[key]=value;
  }}
});
