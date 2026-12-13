import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BookingProviderError, createBookingProvider, createBookingProviderWithAccess, googleBookingEventId } from "../src/lib/booking/providers";
import type { ProviderWrite } from "../src/lib/booking/types";
import { claimPilotInvitation } from "../src/lib/booking/secretariat-pilot-claim";
import { crmPayloadDigest } from "../src/lib/crm-command";

const scope = { workspaceId: "10000000-0000-4000-8000-000000000001", actorId: "20000000-0000-4000-8000-000000000001" };
type Access = Parameters<typeof createBookingProviderWithAccess>[1];
function access(provider: "google" | "microsoft"): Access {
  const calendar = { id: "test-calendar", name: "Approved test calendar", canWrite: true, canRead: true, protectedReadOnly: false, teamsSupported: provider === "microsoft", meetSupported: provider === "google" };
  return { connectionId: "30000000-0000-4000-8000-000000000001", userId: scope.actorId, provider, accessToken: "synthetic-provider-token", calendarId: calendar.id, conflictCalendarIds: [], calendar, calendars: [calendar], accountId: "60000000-0000-4000-8000-000000000001", accountLabel: "hello@novalure.eu", revision: 1 };
}
const write: ProviderWrite = { bookingId: "40000000-0000-4000-8000-000000000001", operationId: "50000000-0000-4000-8000-000000000001", title: "Synthetic appointment", startsAt: "2026-10-26T10:00:00.000Z", endsAt: "2026-10-26T10:30:00.000Z", timeZone: "Europe/Vienna", kind: "meet", location: "" };
function googleEvent(input: Partial<Record<string, unknown>> = {}) {
  return { id: googleBookingEventId(scope, write.operationId), etag: '"etag-1"', start: { dateTime: write.startsAt }, end: { dateTime: write.endsAt }, extendedProperties: { private: { novalureBooking: `${scope.workspaceId}:${write.bookingId}`, novalureOperation: write.operationId } }, ...input };
}
function response(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } }); }

test("pilot Azure claim gates the actual simulated Outlook create", async () => {
  const ms=access("microsoft"), grant=write.bookingId, expiry=Date.now()+60_000, email="tester@example.invalid";
  const sas=new URL("https://fixture.blob.core.windows.net/secretariat-pilot/"+grant);
  sas.search=new URLSearchParams({spr:"https",sr:"b",sp:"c",se:new Date(expiry).toISOString(),
    skoid:"fixture",sktid:"fixture",skt:"fixture",ske:"fixture",skv:"fixture",sv:"fixture",sks:"b",sig:"fixture"}).toString();
  const tokenDigest=createHash("sha256").update(ms.accessToken).digest("hex");
  let marker=false, claims=0, posts=0, unknown=false, rotationOpen=false, revoked=false;
  const previous=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  try { await transport((url,init)=>{
    if(url.hostname==="fixture.blob.core.windows.net"){
      claims++; if(marker)return new Response(null,{status:412});
      marker=true;return new Response(null,{status:201,headers:{etag:'"fixture"',"x-ms-request-id":"fixture"}});
    }
    assert.equal(url.pathname,"/v1.0/me/calendars/test-calendar/events");assert.equal(init.method,"POST");posts++;
    if(unknown)throw Error("simulated lost Graph response");
    return response({...JSON.parse(String(init.body)),id:"fixture-event"});
  },async()=>{
    const config: { providerName?: string } = {};
    let expectedToken=tokenDigest, target=sas.href;
    const adapter=createBookingProviderWithAccess(scope,ms,{requireSecretariatInvitation:true,
      withInvitationWrite:async(effect,send)=>{
        const facts=effect.graphFacts!;
        const binding=crmPayloadDigest(facts);
        const configured=crmPayloadDigest({...facts,calendarId:"test-calendar",recipientHash:createHash("sha256").update(email).digest("hex")});
        return send(()=>claimPilotInvitation(config.providerName,JSON.stringify({binding:configured,account:"fixture",url:target,tokenDigest:expectedToken}),
          {grantId:grant,binding,expiresAt:expiry},effect.tokenDigest,async()=>{if(rotationOpen||revoked)throw Error("not authorized");}));
      }});
    const create=(address=email)=>adapter.create({...write,kind:"teams",invitation:{email:address,name:""}});
    await assert.rejects(create());config.providerName="azure";
    await assert.rejects(create("other@example.invalid"));
    expectedToken="f".repeat(64);await assert.rejects(create());expectedToken=tokenDigest;
    target=sas.href.replace("fixture.blob","other.blob");await assert.rejects(create());target=sas.href;
    rotationOpen=true;await assert.rejects(create());rotationOpen=false;
    revoked=true;await assert.rejects(create());revoked=false;
    assert.deepEqual([claims,posts],[0,0]);
    unknown=true;
    const attempts=await Promise.allSettled([create(),create()]);
    assert.ok(attempts.every(r=>r.status==="rejected"));assert.equal(posts,1);
    await assert.rejects(create());assert.equal(posts,1);
  },ms); } finally {if(previous===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=previous;}
});

test("the actual pilot factory fails before any credential load or provider request",async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw new Error("unexpected provider call");};
  try{
    await assert.rejects(createBookingProvider(scope,"microsoft",{requireSecretariatInvitation:true}),
      error=>error instanceof BookingProviderError&&error.outcome==="rejected"&&error.code==="secretariat_refresh_guard_unavailable");
    assert.equal(calls,0);
  }finally{globalThis.fetch=original;}
});
async function transport(run: (url: URL, init: RequestInit) => Response | Promise<Response>, callback: () => Promise<void>, binding = access("google"), accountProbe?: (init: RequestInit) => Response | Promise<Response>, calendarReply?: Response) {
  const originalFetch = globalThis.fetch;
  const accountId=binding.accountId, calendar={...binding.calendar};
  const originals = Object.fromEntries(["BOOKING_ENGINE_ENABLED", "BOOKING_TEST_BINDINGS_JSON", "VERCEL_ENV", "NODE_ENV"].map(key => [key, process.env[key]]));
  Object.assign(process.env, { NODE_ENV: "test", BOOKING_ENGINE_ENABLED: "1", BOOKING_TEST_BINDINGS_JSON: JSON.stringify([{ workspaceId: scope.workspaceId, userId: scope.actorId, provider: binding.provider, accountId: binding.accountId, calendarId: binding.calendarId }]) });
  delete process.env.VERCEL_ENV;
  globalThis.fetch = async (url, init) => {
    const target=new URL(String(url)),request=init||{};
    if(target.origin==="https://graph.microsoft.com"&&target.pathname==="/v1.0/me")
      return accountProbe ? accountProbe(request) : response({id:accountId,mail:["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase()});
    if(target.origin==="https://graph.microsoft.com" && target.pathname==="/v1.0/me/calendars/"+encodeURIComponent(calendar.id) && !request.method)
      return calendarReply ?? response({id:calendar.id,name:calendar.name,canEdit:calendar.canWrite,allowedOnlineMeetingProviders:["teamsForBusiness"]});
    return run(target,request);
  };
  try { await callback(); }
  finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originals)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

test("Google create uses deterministic base32hex-compatible identity, scoped ownership and honest pending Meet", async () => {
  let calls = 0;
  await transport((url, init) => {
    calls++; assert.equal(init.method, "POST"); assert.equal(url.searchParams.get("conferenceDataVersion"), "1"); assert.equal(url.searchParams.get("sendUpdates"), "none");
    const body = JSON.parse(String(init.body));
    assert.match(body.id, /^[0-9a-v]{5,1024}$/); assert.equal(body.id, googleBookingEventId(scope, write.operationId));
    assert.equal(body.extendedProperties.private.novalureBooking, `${scope.workspaceId}:${write.bookingId}`);
    assert.equal(body.conferenceData.createRequest.requestId, body.id); assert.equal(body.attendees, undefined);
    return response(googleEvent({ conferenceData: { createRequest: { status: { statusCode: "pending" } } } }));
  }, async () => {
    const result = await createBookingProviderWithAccess(scope, access("google")).create(write);
    assert.equal(result.videoStatus, "pending"); assert.equal(result.onlineMeetingUrl, null); assert.equal(calls, 1);
  });
});

test("Google timeout is unknown and reconciles deterministic event id without a second creation", async () => {
  let writes = 0; let reads = 0;
  await transport((url, init) => {
    if (init.method === "POST") { writes++; throw new TypeError("synthetic network timeout after accepting write"); }
    reads++; assert.ok(url.pathname.endsWith(`/${googleBookingEventId(scope, write.operationId)}`));
    return response(googleEvent({ hangoutLink: "https://meet.google.com/test-link" }));
  }, async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    await assert.rejects(provider.create(write), error => error instanceof BookingProviderError && error.outcome === "unknown");
    const event = await provider.lookup(write); assert.equal(event?.videoStatus, "ready"); assert.equal(writes, 1); assert.equal(reads, 1);
  });
});

test("A failed Google conference stays unavailable without fabricating a link", async () => {
  await transport(() => response(googleEvent({ conferenceData: { createRequest: { status: { statusCode: "failure" } } } })), async () => {
    const result = await createBookingProviderWithAccess(scope, access("google")).create(write);
    assert.equal(result.videoStatus, "unavailable"); assert.equal(result.onlineMeetingUrl, null);
  });
});

test("Microsoft create carries transaction identity, ownership and UTC times and returns actual Teams link", async () => {
  const microsoft = access("microsoft");
  await transport((url, init) => {
    assert.equal(url.pathname, "/v1.0/me/calendars/test-calendar/events");
    const body = JSON.parse(String(init.body));
    assert.match(body.transactionId, /^[0-9a-f]{64}$/); assert.equal(body.onlineMeetingProvider, "teamsForBusiness"); assert.equal(body.isOnlineMeeting, true);
    assert.deepEqual(body.start, { dateTime: "2026-10-26T10:00:00.000", timeZone: "UTC" });
    assert.equal(body.singleValueExtendedProperties[0].value, `${scope.workspaceId}:${write.bookingId}`);
    assert.equal(body.singleValueExtendedProperties[1].value, write.operationId); assert.equal(body.attendees, undefined);
    return response({ ...body, id: "ms-event", "@odata.etag": 'W/"change1"', onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/test" } });
  }, async () => {
    const result = await createBookingProviderWithAccess(scope, microsoft).create({ ...write, kind: "teams" });
    assert.equal(result.videoStatus, "ready"); assert.ok(result.onlineMeetingUrl?.startsWith("https://teams.microsoft.com/"));
  }, microsoft);
});

test("Microsoft invitation is sent under current server authority and leaves the existing recipient in place", async () => {
  const microsoft=access("microsoft"), invitation={email:"hello@novalure.eu",name:"Synthetic owner"};
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let writes=0,authorizations=0;
  const existing={id:"ms-event","@odata.etag":'W/"v1"',start:{dateTime:write.startsAt},end:{dateTime:write.endsAt},
    singleValueExtendedProperties:[{id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking",value:`${scope.workspaceId}:${write.bookingId}`}],
    attendees:[{emailAddress:{address:invitation.email.toUpperCase(),name:"Existing attendee"},type:"optional",status:{response:"accepted"}}]};
  try{await transport((_url,init)=>{
    if(init.method==="GET")return response(existing);
    writes++;assert.equal(authorizations,writes);const body=JSON.parse(String(init.body));
    if(init.method==="PATCH"){assert.equal(body.attendees,undefined);assert.equal(new Headers(init.headers).get("If-Match"),'W/"v1"');}
    else assert.equal(body.attendees.at(-1).emailAddress.address,invitation.email);
    return response({...existing,...body,"@odata.etag":'W/"v2"',onlineMeeting:{joinUrl:"https://teams.microsoft.com/l/meetup-join/test"}});
  },async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{withInvitationWrite:async(effect,send)=>{
      assert.deepEqual(effect,{bookingId:write.bookingId,operationId:write.operationId,...invitation});authorizations++;return send();
    }});
    await provider.create({...write,kind:"teams",invitation});await provider.update({...write,kind:"teams",invitation,eventId:"ms-event",etag:'W/"v1"'});
    assert.equal(writes,2);
  },microsoft);}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("the reserved pilot provider denies unguarded writes and uses the invitation callback for create", async () => {
  const microsoft=access("microsoft"), invitation={email:["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase(),name:""};
  const original=process.env.BOOKING_MESSAGES_ENABLED; process.env.BOOKING_MESSAGES_ENABLED="1";
  let writes=0, guardCalls=0;
  try { await transport((_url,init)=>{
    assert.equal(init.method,"POST"); writes++; assert.equal(guardCalls,writes);
    const body=JSON.parse(String(init.body));
    return response({...body,id:"synthetic-event","@odata.etag":'W/"v1"'});
  },async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,withInvitationWrite:async(effect,send)=>{
      guardCalls++;assert.equal(effect.bookingId,write.bookingId);assert.equal(effect.operationId,write.operationId);
      assert.equal(effect.email,invitation.email);assert.ok(effect.graphFacts);assert.ok(Object.isFrozen(effect.graphFacts));return send();
    }});
    await assert.rejects(provider.create({...write,kind:"teams"}),/secretariat_invitation_required/);
    const change={...write,kind:"teams" as const,invitation,eventId:"synthetic-event",etag:'W/"v1"'};
    await assert.rejects(provider.update(change),/secretariat_invitation_required/);
    await assert.rejects(provider.delete(change),/secretariat_invitation_required/);
    await assert.rejects(provider.lookup({bookingId:write.bookingId,operationId:write.operationId}),/secretariat_reconciliation_unavailable/);
    await assert.rejects(provider.lookup({bookingId:write.bookingId,operationId:write.operationId,eventId:"synthetic-event"}),/secretariat_reconciliation_unavailable/);
    assert.equal(writes,0); assert.equal(guardCalls,0);
    await provider.create({...write,kind:"teams",invitation}); assert.equal(writes,1);
    const denied=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,withInvitationWrite:async()=>{throw new BookingProviderError("denied","rejected");}});
    await assert.rejects(denied.create({...write,kind:"teams",invitation}),/denied/); assert.equal(writes,1);
  },microsoft); } finally { if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED; else process.env.BOOKING_MESSAGES_ENABLED=original; }
});

test("pilot create keeps the same invitation and operation while authorization awaits", async () => {
  const microsoft=access("microsoft"), email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const selected={calendarId:microsoft.calendarId,connectionId:microsoft.connectionId,revision:microsoft.revision,accountId:microsoft.accountId};
  const original=process.env.BOOKING_MESSAGES_ENABLED; process.env.BOOKING_MESSAGES_ENABLED="1";
  let ready!:()=>void, release!:()=>void, facts:import("../src/lib/booking/secretariat-graph-facts").SecretariatGraphFacts|undefined;
  const entered=new Promise<void>(resolve=>{ready=resolve;}), waiting=new Promise<void>(resolve=>{release=resolve;});
  try { await transport((_url,init)=>{
    const body=JSON.parse(String(init.body));
    assert.equal(body.attendees[0].emailAddress.address,email);
    assert.equal(body.singleValueExtendedProperties[1].value,write.operationId);
    assert.ok(facts);assert.equal(facts.subject,body.subject);assert.equal(facts.start,`${body.start.dateTime}Z`);
    assert.equal(facts.end,`${body.end.dateTime}Z`);assert.equal(facts.location,body.location.displayName);
    assert.equal(facts.recipientHash,createHash("sha256").update(email).digest("hex"));assert.equal(facts.calendarId,selected.calendarId);
    assert.equal(facts.connectionId,selected.connectionId);assert.equal(facts.connectionRevision,selected.revision);assert.equal(facts.accountId,selected.accountId);
    assert.equal(facts.bookingMarker,body.singleValueExtendedProperties[0].value);assert.equal(facts.transactionId,body.transactionId);
    assert.equal(JSON.stringify(facts).includes(email),false);
    return response({...body,id:"synthetic-event","@odata.etag":'W/"v1"'});
  },async()=>{
    const input={...write,kind:"teams" as const,invitation:{email,name:""}};
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      beforeWrite:async()=>{ready();await waiting;},
      withInvitationWrite:async(effect,send)=>{assert.equal(effect.email,email);assert.equal(effect.operationId,write.operationId);facts=effect.graphFacts;return send();}});
    const pending=provider.create(input); await entered;
    input.invitation.email=["CHANGED",["EXAMPLE","INVALID"].join(".")].join("@"); input.operationId=scope.actorId;input.title="Changed";input.startsAt="2026-10-27T10:00:00.000Z";
    microsoft.connectionId="changed";microsoft.revision=2;microsoft.accountId="changed";microsoft.calendarId="changed";
    release(); await pending;
  },microsoft); } finally { if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED; else process.env.BOOKING_MESSAGES_ENABLED=original; }
});

test("pilot checks the actual snapshotted token against the provider account within the guarded callback", async () => {
  const microsoft=access("microsoft"), token=microsoft.accessToken, id=microsoft.accountId;
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let within=false,writes=0,probes=0,release!:()=>void,entered!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
  try {await transport((_url,init)=>{
    assert.equal(within,true);assert.equal(new Headers(init.headers).get("authorization"),`Bearer ${token}`);writes++;
    return response({...JSON.parse(String(init.body)),id:"synthetic-event"});
  },async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      withInvitationWrite:async(_effect,send)=>{within=true;try{return await send();}finally{within=false;}}});
    const pending=provider.create({...write,kind:"teams",invitation:{email,name:""}});
    await started;microsoft.accessToken="changed-after-factory";microsoft.accountId="70000000-0000-4000-8000-000000000001";release();
    await pending;assert.equal(probes,1);assert.equal(writes,1);
  },microsoft,async init=>{
    assert.equal(within,true);assert.equal(new Headers(init.headers).get("authorization"),`Bearer ${token}`);probes++;entered();await waiting;
    return response({id,mail:email});
  });}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("pilot expiry during the account lookup blocks the invitation transport",async()=>{
  const microsoft=access("microsoft"),email="synthetic@example.invalid";
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let valid=true,writes=0,checks=0;
  try {await transport(()=>{writes++;return response({});},async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      withInvitationWrite:async(_effect,send)=>send(async()=>{
        checks++;
        if(!valid)throw new BookingProviderError("expired_authority","rejected");
      })});
    await assert.rejects(provider.create({...write,kind:"teams",invitation:{email,name:""}}),/expired_authority/);
    assert.deepEqual([checks,writes],[1,0]);
  },microsoft,async()=>{valid=false;return response({id:microsoft.accountId,mail:email});});}
  finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});
test("pilot rejects a changed delegated calendar before the marker or Outlook POST",async()=>{
  const binding=access("microsoft"),original=process.env.BOOKING_MESSAGES_ENABLED;
  process.env.BOOKING_MESSAGES_ENABLED="1";
  let claims=0,writes=0;
  try {
    const calendar={id:binding.calendarId,name:"Synthetic",canEdit:true,allowedOnlineMeetingProviders:["teamsForBusiness"]};
    for (const change of [{id:"other"},{canEdit:false},{allowedOnlineMeetingProviders:[]},{name:"Sekretariat Grasl Immobilien"}]) {
      await transport(()=>{writes++;throw Error("unexpected write");},async()=>{
        const provider=createBookingProviderWithAccess(scope,binding,{requireSecretariatInvitation:true,
          withInvitationWrite:(_effect,send)=>send(async()=>{claims++;})});
        await assert.rejects(provider.create({...write,kind:"teams",invitation:{email:"tester@example.invalid",name:""}}),/secretariat_calendar_unverified/);
      },binding,undefined,response({...calendar,...change}));
    }
    assert.deepEqual([claims,writes],[0,0]);
  } finally { if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original; }
});

test("pilot never writes on account mismatch, invalid identity or failed profile read", async () => {
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  try {for(const probe of [
    ()=>response({id:"70000000-0000-4000-8000-000000000001",mail:email}),
    ()=>response({id:"invalid",mail:email}),
    ()=>response({id:"60000000-0000-4000-8000-000000000001"}),
    ()=>response({},401),
    ()=>{throw new Error("synthetic network failure");},
  ]){
    const microsoft=access("microsoft");let writes=0;
    await transport(()=>{writes++;return response({});},async()=>{
      const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,withInvitationWrite:async(_effect,send)=>send()});
      await assert.rejects(provider.create({...write,kind:"teams",invitation:{email,name:""}}),/secretariat_account_unverified/);
      assert.equal(writes,0);
    },microsoft,probe);
  }}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("pilot callback cannot return a fabricated result while its account read is pending", async () => {
  const microsoft=access("microsoft"),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let release!:()=>void, writes=0, pending:Promise<Response>|undefined;
  const waiting=new Promise<void>(resolve=>{release=resolve;});
  try {await transport(()=>{writes++;return response({});},async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      withInvitationWrite:async(_effect,send)=>{pending=send();return response({id:"fabricated"});}});
    await assert.rejects(provider.create({...write,kind:"teams",invitation:{email,name:""}}),/secretariat_write_not_sent/);
    release();await assert.rejects(pending!,/secretariat_write_window_closed/);assert.equal(writes,0);
  },microsoft,async()=>{await waiting;return response({id:microsoft.accountId,mail:email});});}
  finally{release();if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("pilot callback failure after transport starts is an unknown outcome", async () => {
  const microsoft=access("microsoft"),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let started!:()=>void,release!:()=>void,pending:Promise<Response>|undefined;
  const entered=new Promise<void>(resolve=>{started=resolve;}),waiting=new Promise<void>(resolve=>{release=resolve;});
  try {await transport(async()=>{started();await waiting;return response({id:"synthetic-event"});},async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      withInvitationWrite:async(_effect,send)=>{pending=send();await entered;throw new BookingProviderError("synthetic_denial","rejected");}});
    await assert.rejects(provider.create({...write,kind:"teams",invitation:{email,name:""}}),
      error=>error instanceof BookingProviderError&&error.outcome==="unknown"&&error.code==="secretariat_write_unconfirmed");
    release();await pending;
  },microsoft);}finally{release();if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("pilot factory snapshots its required guard and callback against later mutation",async()=>{
  const microsoft=access("microsoft"),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let ready!:()=>void,release!:()=>void,guardCalls=0,replacedCalls=0,writes=0;
  const entered=new Promise<void>(resolve=>{ready=resolve;}),waiting=new Promise<void>(resolve=>{release=resolve;});
  try {await transport((_url,init)=>{writes++;const body=JSON.parse(String(init.body));return response({...body,id:"synthetic-event"});},async()=>{
    const options={requireSecretariatInvitation:true,beforeWrite:async()=>{ready();await waiting;},
      withInvitationWrite:async(_effect:unknown,send:()=>Promise<Response>)=>{guardCalls++;return send();}};
    const provider=createBookingProviderWithAccess(scope,microsoft,options);
    options.requireSecretariatInvitation=false;
    await assert.rejects(provider.create({...write,kind:"teams"}),/secretariat_invitation_required/);
    let reads=0;
    const getterOptions={get requireSecretariatInvitation(){return ++reads===1;},withInvitationWrite:options.withInvitationWrite};
    const getterProvider=createBookingProviderWithAccess(scope,microsoft,getterOptions);
    await assert.rejects(getterProvider.create({...write,kind:"teams"}),/secretariat_invitation_required/);
    const pending=provider.create({...write,kind:"teams",invitation:{email,name:""}});await entered;
    options.withInvitationWrite=async(_effect,send)=>{replacedCalls++;return send();};
    release();await pending;
    assert.equal(guardCalls,1);assert.equal(replacedCalls,0);assert.equal(writes,1);
  },microsoft);}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("pilot transport callback is one-shot and expires with the guarded window",async()=>{
  const microsoft=access("microsoft"),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";
  let saved:(()=>Promise<Response>)|undefined,writes=0;
  try {await transport((_url,init)=>{writes++;const body=JSON.parse(String(init.body));return response({...body,id:"synthetic-event"});},async()=>{
    const provider=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,withInvitationWrite:async(_effect,send)=>{
      saved=send;const first=send();assert.throws(()=>send(),/secretariat_write_window_closed/);return first;
    }});
    await provider.create({...write,kind:"teams",invitation:{email,name:""}});
    assert.ok(saved);assert.throws(()=>saved!(),/secretariat_write_window_closed/);assert.equal(writes,1);
    const unsent=createBookingProviderWithAccess(scope,microsoft,{requireSecretariatInvitation:true,
      withInvitationWrite:async()=>response({id:"fabricated-test-result"})});
    await assert.rejects(unsent.create({...write,kind:"teams",invitation:{email,name:""}}),/secretariat_write_not_sent/);
    assert.equal(writes,1);
  },microsoft);}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("invitation denial is definite before a provider mutation and Google receives no attendee", async () => {
  const microsoft=access("microsoft"), invitation={email:"hello@novalure.eu",name:"Synthetic owner"};
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";let calls=0;
  try{await transport(()=>{calls++;return response({});},async()=>{
    await assert.rejects(createBookingProviderWithAccess(scope,microsoft).create({...write,kind:"teams",invitation}),e=>e instanceof BookingProviderError&&e.outcome==="rejected"&&e.code==="booking_invitation_not_authorized");
    const denied=createBookingProviderWithAccess(scope,microsoft,{withInvitationWrite:async()=>{throw new BookingProviderError("BOOKING_INVITATION_CHANGED","rejected");}});
    await assert.rejects(denied.create({...write,kind:"teams",invitation}),e=>e instanceof BookingProviderError&&e.outcome==="rejected");
    process.env.BOOKING_MESSAGES_ENABLED="0";await assert.rejects(denied.create({...write,kind:"teams",invitation}),/booking_invitation_not_authorized/);assert.equal(calls,0);
  },microsoft);
  await transport((_url,init)=>{const body=JSON.parse(String(init.body));assert.equal(body.attendees,undefined);return response(googleEvent());},async()=>{await createBookingProviderWithAccess(scope,access("google")).create({...write,invitation});});
  }finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("existing Microsoft attendees cannot bypass message authority on reschedule or cancellation", async()=>{
  const microsoft=access("microsoft"),invitation={email:"hello@novalure.eu",name:"Synthetic owner"};
  const original=process.env.BOOKING_MESSAGES_ENABLED;process.env.BOOKING_MESSAGES_ENABLED="1";let mutations=0;
  const existing={id:"ms-event","@odata.etag":'W/"v1"',start:{dateTime:write.startsAt},end:{dateTime:write.endsAt},
    attendees:[{emailAddress:{address:invitation.email,name:invitation.name},type:"required"}],
    singleValueExtendedProperties:[{id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking",value:`${scope.workspaceId}:${write.bookingId}`}]};
  try{await transport((_url,init)=>{if(init.method==="GET")return response(existing);mutations++;return new Response(null,{status:204});},async()=>{
    const plain=createBookingProviderWithAccess(scope,microsoft),input={...write,kind:"teams" as const,eventId:"ms-event",etag:'W/"v1"'};
    for(const action of ["update","delete"] as const)await assert.rejects(plain[action](input),e=>e instanceof BookingProviderError&&e.outcome==="rejected"&&e.code==="booking_invitation_not_authorized");
    const denied=createBookingProviderWithAccess(scope,microsoft,{withInvitationWrite:async()=>{throw new BookingProviderError("BOOKING_INVITATION_CHANGED","rejected");}});
    for(const action of ["update","delete"] as const)await assert.rejects(denied[action]({...input,invitation}),e=>e instanceof BookingProviderError&&e.outcome==="rejected");
    process.env.BOOKING_MESSAGES_ENABLED="0";
    for(const action of ["update","delete"] as const)await assert.rejects(denied[action]({...input,invitation}),/booking_invitation_not_authorized/);
    assert.equal(mutations,0);process.env.BOOKING_MESSAGES_ENABLED="1";
    let checked=false;await createBookingProviderWithAccess(scope,microsoft,{withInvitationWrite:async(effect,send)=>{assert.equal(effect.email,invitation.email);checked=true;return send();}}).delete({...input,invitation});
    assert.equal(checked,true);assert.equal(mutations,1);
    existing.attendees.push({emailAddress:{address:"additional@example.invalid",name:"Additional attendee"},type:"optional"});
    const allowedRecipient=createBookingProviderWithAccess(scope,microsoft,{withInvitationWrite:async(_effect,send)=>send()});
    for(const action of ["update","delete"] as const)await assert.rejects(allowedRecipient[action]({...input,invitation}),e=>e instanceof BookingProviderError&&e.outcome==="rejected"&&e.code==="booking_invitation_not_authorized");
    assert.equal(mutations,1,"the additional attendee prevents both mutations");
  },microsoft);}finally{if(original===undefined)delete process.env.BOOKING_MESSAGES_ENABLED;else process.env.BOOKING_MESSAGES_ENABLED=original;}
});

test("Unsupported Teams/Meet capability and protected calendar fail before transport", async () => {
  let calls = 0;
  const microsoft = access("microsoft"); microsoft.calendar.teamsSupported = false;
  await transport(() => { calls++; return response({}); }, async () => {
    await assert.rejects(createBookingProviderWithAccess(scope, microsoft).create({ ...write, kind: "teams" }), /teams_not_supported/);
    const google = access("google"); google.calendar.meetSupported = false;
    await assert.rejects(createBookingProviderWithAccess(scope, google).create(write), /booking_test_binding_missing/);
    microsoft.calendar.protectedReadOnly = true;
    await assert.rejects(createBookingProviderWithAccess(scope, microsoft).create({ ...write, kind: "phone" }), /calendar_read_only/);
    assert.equal(calls, 0);
  }, microsoft);
  const google = access("google"); google.calendar.meetSupported = false;
  await transport(() => { calls++; return response({}); }, async () => {
    await assert.rejects(createBookingProviderWithAccess(scope, google).create(write), /meet_not_supported/); assert.equal(calls, 0);
  });
});

test("Final write gate denies unactivated Production, missing enable and unapproved exact account/calendar", async () => {
  let calls = 0;
  await transport(() => { calls++; return response({}); }, async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    process.env.VERCEL_ENV = "production";
    await assert.rejects(provider.create(write), /BOOKING_NOT_ENABLED/);
    process.env.VERCEL_ENV = "preview"; delete process.env.BOOKING_ENGINE_ENABLED;
    await assert.rejects(provider.create(write), /booking_preview_only/);
    process.env.BOOKING_ENGINE_ENABLED = "1"; process.env.BOOKING_TEST_BINDINGS_JSON = JSON.stringify([{ workspaceId: scope.workspaceId, userId: scope.actorId, provider: "google", accountId: "other-account", calendarId: "test-calendar" }]);
    await assert.rejects(provider.create(write), /booking_test_binding_missing/); assert.equal(calls, 0);
  });
});

test("Google busy expansion handles Vienna DST whole days, exceptions and transparent entries", async () => {
  await transport((url) => {
    assert.equal(url.searchParams.get("singleEvents"), "true"); assert.equal(url.searchParams.get("showDeleted"), "false");
    return response({ timeZone: "Europe/Vienna", items: [
      { id: "all-day", start: { date: "2026-10-25" }, end: { date: "2026-10-26" } },
      { id: "instance-exception", recurringEventId: "series", start: { dateTime: "2026-10-26T13:00:00+01:00" }, end: { dateTime: "2026-10-26T14:00:00+01:00" } },
      { id: "transparent", transparency: "transparent" }, { id: "cancelled-instance", status: "cancelled" },
    ] });
  }, async () => {
    const busy = await createBookingProviderWithAccess(scope, access("google")).listBusy({ startsAt: "2026-10-24T00:00:00Z", endsAt: "2026-10-27T00:00:00Z" });
    assert.equal(busy.length, 2); assert.equal(busy[0].startsAt, "2026-10-24T22:00:00.000Z"); assert.equal(busy[0].endsAt, "2026-10-25T23:00:00.000Z");
    assert.equal(busy[1].startsAt, "2026-10-26T12:00:00.000Z");
  });
});

test("Google read-only conflict calendars use freeBusy without reading event contents", async () => {
  const google = access("google"); google.conflictCalendarIds = ["readonly"];
  google.calendars.push({ ...google.calendar, id: "readonly", canWrite: false, protectedReadOnly: true });
  let freeBusy = 0;
  await transport((url, init) => {
    if (url.pathname.endsWith("/freeBusy")) { freeBusy++; assert.deepEqual(JSON.parse(String(init.body)).items, [{ id: "readonly" }]); return response({ calendars: { readonly: { busy: [{ start: write.startsAt, end: write.endsAt }] } } }); }
    assert.ok(!url.pathname.includes("readonly")); return response({ items: [] });
  }, async () => {
    const busy = await createBookingProviderWithAccess(scope, google).listBusy(write); assert.equal(busy.length, 1); assert.equal(freeBusy, 1);
  });
});

test("Malformed provider busy collections fail closed instead of reporting no conflicts", async () => {
  for (const provider of ["microsoft", "google"] as const) {
    const key = provider === "microsoft" ? "value" : "items";
    for (const payload of [{}, { [key]: null }, { [key]: {} }, { [key]: "invalid" }]) {
      const binding = access(provider);
      await transport(() => response(payload), async () => {
        await assert.rejects(createBookingProviderWithAccess(scope, binding).listBusy(write), /provider_invalid_busy_response/);
      }, binding);
    }
  }
});

test("Malformed continuation or subsequent provider pages cannot truncate availability", async () => {
  for (const provider of ["microsoft", "google"] as const) {
    const key = provider === "microsoft" ? "value" : "items";
    const pageKey = provider === "microsoft" ? "@odata.nextLink" : "nextPageToken";
    for (const next of [null, 7, {}, ""]) {
      const binding = access(provider);
      await transport(() => response({ [key]: [], [pageKey]: next }), async () => {
        await assert.rejects(createBookingProviderWithAccess(scope, binding).listBusy(write), /provider_invalid_page/);
      }, binding);
    }
    let pages = 0; const binding = access(provider);
    await transport(url => {
      if (++pages === 1) return response({ [key]: [], [pageKey]: provider === "microsoft" ? `${url.origin}${url.pathname}?$skiptoken=page2` : "page2" });
      return response({ [key]: null });
    }, async () => {
      await assert.rejects(createBookingProviderWithAccess(scope, binding).listBusy(write), /provider_invalid_busy_response/); assert.equal(pages, 2);
    }, binding);
  }
});

test("Malformed freeBusy errors, ranges and missing calendar cannot claim conflict freedom", async () => {
  const google = access("google"); google.conflictCalendarIds = ["readonly"];
  google.calendars.push({ ...google.calendar, id: "readonly", canWrite: false, protectedReadOnly: true });
  const malformed = [{}, { calendars: {} }, { calendars: { readonly: { busy: null } } }, { calendars: { readonly: { busy: [], errors: {} } } },
    { calendars: { readonly: { busy: [], errors: [{ reason: "forbidden" }] } } },
    { calendars: { readonly: { busy: [{ start: write.endsAt, end: write.startsAt }] } } },
    { calendars: { readonly: { busy: [{ start: write.startsAt }] } } }];
  for (const payload of malformed) await transport(url => response(url.pathname.endsWith("/freeBusy") ? payload : { items: [] }), async () => {
    await assert.rejects(createBookingProviderWithAccess(scope, google).listBusy(write), error => error instanceof BookingProviderError);
  });
});

test("Microsoft calendarView expands recurring instances, follows safe pages and excludes only own selected event", async () => {
  const microsoft = access("microsoft"); let reads = 0;
  await transport((url, init) => {
    reads++; assert.ok(url.pathname.endsWith("/calendarView")); assert.equal(new Headers(init.headers).get("Prefer"), 'outlook.timezone="UTC"');
    if (reads === 1) return response({ value: [{ id: "own", start: { dateTime: "2026-10-26T10:00:00" }, end: { dateTime: "2026-10-26T11:00:00" } }, { showAs: "free" }, { isCancelled: true }], "@odata.nextLink": `${url.origin}${url.pathname}?$skiptoken=page2` });
    return response({ value: [{ id: "recurrence-exception", start: { dateTime: "2026-10-26T12:00:00.0000000" }, end: { dateTime: "2026-10-26T13:00:00.0000000" } }] });
  }, async () => {
    const busy = await createBookingProviderWithAccess(scope, microsoft).listBusy({ ...write, excludeEventId: "own" }); assert.equal(busy.length, 1); assert.equal(busy[0].eventId, "recurrence-exception"); assert.equal(reads, 2);
  }, microsoft);
});

test("Provider-owned lookup denies foreign booking marker and update denies stale etag", async () => {
  let mutations = 0;
  await transport((_url, init) => { if (init.method !== "GET") mutations++; return response(googleEvent({ extendedProperties: { private: { novalureBooking: "foreign:booking" } } })); }, async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    await assert.rejects(provider.update({ ...write, eventId: "foreign-event", etag: '"etag-1"' }), /provider_event_not_owned/);
    await assert.rejects(provider.delete({ ...write, eventId: "foreign-event", etag: '"etag-1"' }), /provider_event_not_owned/);
    assert.equal(mutations, 0);
  });
  await transport((_url, init) => { if (init.method !== "GET") mutations++; return response(googleEvent()); }, async () => {
    await assert.rejects(createBookingProviderWithAccess(scope, access("google")).update({ ...write, eventId: "own-event", etag: '"stale"' }), /provider_event_changed/); assert.equal(mutations, 0);
  });
});

test("Updates/deletes send current If-Match and leave Meet creation request unchanged", async () => {
  let writes = 0;
  await transport((_url, init) => {
    if (init.method === "GET") return response(googleEvent());
    writes++; assert.equal(new Headers(init.headers).get("If-Match"), '"etag-1"');
    if (init.method === "PATCH") { const body = JSON.parse(String(init.body)); assert.equal(body.conferenceData, undefined); return response(googleEvent({ ...body, etag: '"etag-2"' })); }
    assert.equal(init.method, "DELETE"); return new Response(null, { status: 204 });
  }, async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    const event = await provider.update({ ...write, eventId: "own-event", etag: '"etag-1"' }); assert.equal(event.etag, '"etag-2"');
    await provider.delete({ ...write, eventId: "own-event", etag: '"etag-1"' }); assert.equal(writes, 2);
  });
});

test("Untrusted provider pagination never receives the access token", async () => {
  let reads = 0; const microsoft = access("microsoft");
  await transport(() => { reads++; return response({ value: [], "@odata.nextLink": "https://untrusted.invalid/collect" }); }, async () => {
    await assert.rejects(createBookingProviderWithAccess(scope, microsoft).listBusy(write), /provider_invalid_page/); assert.equal(reads, 1);
  }, microsoft);
});

test("A missing previously mapped event reconciles deletion while absent create remains unproven", async () => {
  await transport(() => response({}, 404), async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    const removed = await provider.lookup({ ...write, eventId: "previously-owned-event" });
    assert.equal(removed?.cancelled, true); assert.equal(removed?.eventId, "previously-owned-event");
    assert.equal(await provider.lookup(write), null);
  });
});

test("Successful writes with malformed event times remain unknown for reconciliation", async () => {
  let writes = 0;
  await transport((_url, init) => {
    if (init.method === "GET") return response(googleEvent());
    writes++;
    return response(googleEvent({ start: { dateTime: "invalid-provider-time" } }));
  }, async () => {
    const provider = createBookingProviderWithAccess(scope, access("google"));
    const unknown = (error: unknown) => error instanceof BookingProviderError && error.outcome === "unknown";
    await assert.rejects(provider.create(write), unknown);
    await assert.rejects(provider.update({ ...write, eventId: "own-event", etag: '"etag-1"' }), unknown);
    assert.equal(writes, 2);
    assert.equal((await provider.lookup(write))?.eventId, googleBookingEventId(scope, write.operationId));
    assert.equal(writes, 2);
  });
});

test("Cross-employee access is denied at adapter construction", () => {
  const google = access("google"); google.userId = "other-user";
  assert.throws(() => createBookingProviderWithAccess(scope, google), /connection_actor_mismatch/);
});
