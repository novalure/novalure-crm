import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { digestSecretariatBookingReconnectWrite } from "../src/lib/booking/secretariat-booking-reconnect-write-digest";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const fixture={workspaceId:id(1),userId:id(2),connectionId:id(3),provider:"microsoft",status:"connected",accountId:id(4),
  accountLabel:"synthetic@example.invalid",encryptedTokens:"b1.synthetic-iv.synthetic-tag.synthetic-ciphertext",expiresAt:"2026-12-11T12:34:56.789Z",
  scopes:["openid","https://graph.microsoft.com/User.Read"],calendars:[{id:"synthetic-calendar",name:"Test Ω 🛰",
    canRead:true,canWrite:true,teamsSupported:true,meetSupported:false,protectedReadOnly:false}],
  writeCalendarId:"synthetic-calendar",conflictCalendarIds:["synthetic-conflict"],errorCode:null,revision:2};

test("versioned write digest is deterministic, exact and insensitive to object key order",()=>{
  const vector=JSON.parse(readFileSync(new URL("./fixtures/secretariat-booking-reconnect-write-v1.json",import.meta.url),"utf8"));
  assert.deepEqual(vector.write,fixture);
  const digest=digestSecretariatBookingReconnectWrite(fixture);
  assert.equal(digest,vector.digest);
  assert.equal(digestSecretariatBookingReconnectWrite(Object.fromEntries(Object.entries(fixture).reverse())),digest);
  assert.equal(digest.includes(fixture.accountLabel),false);
});

test("every stored semantic field changes the digest, including order and optional values",()=>{
  const baseline=digestSecretariatBookingReconnectWrite(fixture);
  const variants=[{workspaceId:id(8)},{userId:id(8)},{connectionId:id(8)},{accountId:id(8)},
    {accountLabel:"different@example.invalid"},{encryptedTokens:"b1.other"},{expiresAt:"2026-12-11T12:34:56.790Z"},
    {scopes:[...fixture.scopes].reverse()},{calendars:[{...fixture.calendars[0]!,name:"Test Ω 🛰 changed"}]},
    {writeCalendarId:null},{conflictCalendarIds:[]},{errorCode:""},{revision:3}];
  for(const changed of variants)assert.notEqual(digestSecretariatBookingReconnectWrite({...fixture,...changed}),baseline);
  for(const key of ["id","name","canRead","canWrite","teamsSupported","meetSupported","protectedReadOnly"] as const){
    const item={...fixture.calendars[0]!};
    if(key==="id"||key==="name")item[key]+="x";else item[key]=!item[key];
    assert.notEqual(digestSecretariatBookingReconnectWrite({...fixture,calendars:[item]}),baseline);
  }
});

test("invalid shape, noncanonical times and PostgreSQL-incompatible text fail closed",()=>{
  for(const bad of [{...fixture,provider:"google"},{...fixture,status:"disconnected"},{...fixture,revision:0},
    {...fixture,expiresAt:"2026-12-11T12:34:56.789123Z"},{...fixture,expiresAt:"0000-01-01T00:00:00.000Z"},
    {...fixture,accountLabel:"bad\u0000text"},{...fixture,accountLabel:"bad\ud800text"},
    {...fixture,calendars:Array.from({length:590},()=>({...fixture.calendars[0],name:"x".repeat(1800)}))},
    {...fixture,calendars:[{...fixture.calendars[0],unexpected:true}]},{...fixture,unexpected:"value"}])
    assert.throws(()=>digestSecretariatBookingReconnectWrite(bad),/SECRETARIAT_RECONNECT_WRITE_INVALID/);
});
