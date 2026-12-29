import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { allowedWindows, canDial, consentVersion, parseCallback, schedule, verifiedBody } from "../src/lib/developer-callback/contract";
import { processCallbacks } from "../src/lib/developer-callback/worker";

const time = Date.parse("2026-12-29T09:00:00Z");
const contact = {
  submissionId: randomUUID(), language: "de", name: "Synthetic only", email: "example@example.invalid",
  phone: "+35315550123", company: "", role: "developer", inquiry: "", services: ["campaigns"],
  contactMethod: "ai", callbackWindow: "morning", aiCallbackConsent: true, consentVersion,
};
const payload = (overrides = {}) => JSON.stringify({source:"novalure.eu", clientHash:"a".repeat(64), contact:{...contact,...overrides}});
const request = parseCallback(payload(),time)!.request;

test("authenticated intake, freshness and integrity", t => {
  const prior = process.env;
  const secret = randomUUID();
  process.env = { NODE_ENV: "test", NOVALURE_CALLBACK_SECRET: secret };
  t.after(() => { process.env = prior; });
  const raw = payload();
  const headers = new Headers({
    "x-novalure-timestamp": String(time),
    "x-novalure-signature": createHmac("sha256",secret).update("callback-v1."+time+"."+raw).digest("hex"),
  });
  assert.equal(verifiedBody(raw,headers,time),true);
  assert.equal(verifiedBody(raw,headers,time+300001),false);
  assert.equal(verifiedBody(raw+" ",headers,time),false);
  assert.equal(verifiedBody(raw,new Headers(),time),false);
});
test("no implicit AI consent, arbitrary target, timing or provider instructions", () => {
  for (const change of [{role:"unknown"}, {role:null}, {role:undefined}, {aiCallbackConsent:false}, {aiCallbackConsent:"true"}, {consentVersion:"stale"},
    {contactMethod:"email"}, {tool:"transfer"}, {scheduledAt:"now"}, {language:"fr"}, {phone:"+442079460123"},
    {phone:"+498001234567"}, {services:["unsure","campaigns"]}]) assert.equal(parseCallback(payload(change),time),null);
  const manual = parseCallback(payload({contactMethod:"human", aiCallbackConsent:false, consentVersion:""}),time);
  assert.equal(manual?.request.contactMethod,"human");
  for (const phone of ["+35315550123","+493012345678","+43123456789","+34912345678"]) assert.ok(canDial(phone),phone);
});
test("Dublin windows honour both DST changes, weekends, and the 18:00 boundary", () => {
  assert.deepEqual(allowedWindows(Date.parse("2026-12-29T17:59:59Z")),["next","afternoon"]);
  assert.deepEqual(allowedWindows(Date.parse("2026-12-29T18:00:00Z")),[]);
  assert.deepEqual(allowedWindows(Date.parse("2026-06-29T07:00:00Z")),["next","morning"]);
  assert.deepEqual(allowedWindows(Date.parse("2026-06-29T11:00:00Z")),["next","afternoon"]);
  assert.equal(schedule(Date.parse("2026-03-27T18:01:00Z"),"next").scheduledAt,"2026-03-30T07:00:00.000Z");
  assert.equal(schedule(Date.parse("2026-10-23T12:01:00Z"),"morning").scheduledAt,"2026-10-26T08:00:00.000Z");
  assert.equal(schedule(time,"afternoon").scheduledAt,"2026-12-29T12:00:00.000Z");
});

function fake() {
  const done: string[] = [];
  const callId = randomUUID();
  const submissionId = contact.submissionId;
  let claimed = false;
  const deps: Parameters<typeof processCallbacks>[0] = {
    now: () => time, dispatchEnabled: () => true,
    pendingCallbackCalls: async () => [],
    pollVapiCall: async () => ({outcome:"interested",note:""}),
    completeCallback: async (id,result) => { assert.equal(id,submissionId); done.push(result.outcome); },
    claimCallback: async windows => {
      assert.deepEqual(windows,["next","morning"]);
      if (claimed) return null;
      claimed = true;
      return {submissionId,request};
    },
    startVapiCall: async () => { done.push("called"); return callId; },
    recordCallbackCall: async (id,providerId) => { assert.equal(id,submissionId); assert.equal(providerId,callId); done.push("saved"); },
  };
  return { deps, done, calls: [{submissionId,callId,phone:request.phone,startedAt:request.scheduledAt}] };
}
test("a single claim starts a call, then reconciles it outside office hours", async () => {
  const {deps,done,calls} = fake();
  await processCallbacks(deps);
  await processCallbacks(deps);
  await processCallbacks({...deps,now:()=>time+12*3600000,pendingCallbackCalls:async()=>calls});
  assert.deepEqual(done,["called","saved","interested"]);
});
test("no paid claim starts when provider setup would cross a Dublin cutoff", async () => {
  const {deps}=fake();
  const seen:string[][]=[];
  for (const instant of ["2026-12-29T11:59:50Z","2026-12-29T17:59:30Z","2026-06-29T16:59:59Z"]) {
    await processCallbacks({...deps,now:()=>Date.parse(instant),claimCallback:async windows=>{seen.push(windows);return null;}});
  }
  assert.deepEqual(seen,[["next"]]);
});
test("an ambiguous POST cannot dispatch again", async () => {
  const {deps,done} = fake();
  deps.startVapiCall = async () => { done.push("timeout"); throw Error(); };
  await processCallbacks(deps);
  await processCallbacks(deps);
  assert.deepEqual(done,["timeout","unknown"]);
});
test("disabled dispatch still reconciles existing calls and an unreadable GET stays pending",async () => {
  const {deps,done,calls} = fake();
  deps.dispatchEnabled = () => false;
  deps.pendingCallbackCalls = async () => calls;
  assert.equal((await processCallbacks({...deps,pollVapiCall:async()=>{throw Error();}})).errors,1);
  await processCallbacks(deps);
  assert.deepEqual(done,["interested"]);
});
