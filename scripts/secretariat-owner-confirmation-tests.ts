import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import type {PoolClient} from "@neondatabase/serverless";
import type {AppSession} from "../src/lib/auth/session";
import {digestSecretariatTestDecision} from "../src/lib/booking/secretariat-decision-contract";
import {confirmSecretariatOwnerDecision,confirmSecretariatOwnerForm} from "../src/lib/booking/secretariat-owner-confirmation";
import {readSecretariatOwnerCandidate} from "../src/lib/booking/secretariat-owner-candidate";
import {runWithTenantTransaction} from "../src/lib/db/transaction-context";
import type {TenantTransaction} from "../src/lib/db/tenant-client";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const candidate={contractVersion:"crm-secretariat-booking-test-decision-v2",mode:"test",grantId:id(1),decisionId:id(2),principalId:id(3),
  delegationKeyDigest:"a".repeat(64),ownerUserId:id(4),ownerIdentityId:id(5),ownerSessionId:id(6),ownerPreparedAt:"2026-12-11T09:00:00.000Z",
  workspaceId:id(7),projectId:id(8),actorUserId:id(9),sourceGrantId:id(10),originalOperationId:id(11),originalRevision:1,
  originalPayloadHash:"b".repeat(64),originalLeadId:id(12),originalSubmissionId:id(13),originalContactId:id(14),originalAcceptedAt:"2026-12-01T10:00:00.000Z",
  targetContactId:id(15),organizerId:id(16),publicationId:id(17),publicationRevision:1,appointmentTypeId:id(18),connectionId:id(19),connectionRevision:1,
  calendarId:"synthetic-calendar",appointmentKind:"teams",eventTitle:"Synthetischer Termin",organizerName:"Synthetischer Organisator",
  testRecipientDigest:"d".repeat(64),testConsent:true,selectedStart:"2026-12-11T10:00:00.000Z",selectedEnd:"2026-12-11T10:30:00.000Z",
  availabilityDate:"2026-12-11",timeZone:"Europe/Vienna",consentReference:id(20),summaryDigest:"e".repeat(64),holdKey:id(21),
  receiverDeploymentId:"dpl_synthetic",receiverRevision:"c".repeat(40),notBefore:"2026-12-11T09:00:00.000Z",expiresAt:"2026-12-11T09:30:00.000Z"};
const session={authenticated:true,source:"cookie",role:"owner",workspaceId:candidate.workspaceId,userId:candidate.ownerUserId,
  authIdentityId:candidate.ownerIdentityId,authSessionId:candidate.ownerSessionId} as AppSession;
function fixture(failCommit:boolean|"missing"=false,clockMode?:"before"|"after"|"posterror",ownerView?:unknown,projectWritable=true,calendarMatches=true){
  const statements:string[]=[],args:unknown[][]=[],releases:unknown[]=[];let clockCalls=0;
  const client={query:async(sql:string,params:unknown[]=[])=>{
    statements.push(sql);
    if(sql.includes("runtime_role.rolsuper"))return {rows:[{safe:true}]};
    if(sql.includes("set_config('app.tenant_id'"))return {rows:[{workspaceId:params[0],actorId:params[1]}]};
    if(sql.includes("crm_lock_active_member"))return {rows:[{role:"owner",productRole:"platform_admin",operatingModel:"novalure_internal",authIdentityId:session.authIdentityId}]};
    if(sql.includes("crm_lock_active_session"))return {rows:[{active:true}]};
    if(sql.includes("crm_lock_project_access"))return {rows:[{allowed:projectWritable&&params[0]===candidate.workspaceId&&params[1]===candidate.projectId&&params[2]===true&&params[3]===session.userId}]};
    if(sql.includes("select id from projects"))return {rows:[{id:candidate.projectId}]};
    if(sql.includes("from public.booking_calendar_connections c")){
      assert.deepEqual(params,[candidate.workspaceId,candidate.organizerId,candidate.connectionId,candidate.connectionRevision,candidate.calendarId]);
      return {rows:calendarMatches?[{id:candidate.connectionId}]:[]};
    }
    if(sql.includes("crm_secretariat_booking_owner_candidate"))return {rows:[{candidate:ownerView}]};
    if(sql.includes("crm_secretariat_booking_decide")){args.push(params);return {rows:[{decisionResult:{decisionHash:digestSecretariatTestDecision(candidate),validUntil:"2026-12-11T09:04:00.000Z"}}]};}
    if(sql.includes("clock_timestamp() <")){clockCalls++;if(clockMode==="posterror"&&clockCalls===2)throw new Error("synthetic clock read failure");
      return {rows:[{valid:clockMode==="before"?false:clockMode==="after"?clockCalls===1:true}]};}
    if(sql==="commit"&&failCommit===true)throw new Error("synthetic commit acknowledgement lost");
    return {rows:[],command:sql==="commit"&&failCommit!=="missing"?"COMMIT":undefined};
  },release:(discard?:boolean)=>{releases.push(discard);}} as unknown as PoolClient;
  return {pool:{connect:async()=>client},statements,args,releases};
}

test("owner without project write access cannot record a test selection",async()=>{
  const f=fixture(false,undefined,undefined,false);
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digestSecretariatTestDecision(candidate),f),
    {code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(f.args.length,0);
});

test("a missing or changed organizer calendar blocks the decision write",async()=>{
  const f=fixture(false,undefined,undefined,true,false);
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digestSecretariatTestDecision(candidate),f),
    {code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(f.args.length,0);
});

test("confirmation submits only exact snapshot bytes for the same personal owner session",async()=>{
  const digest=digestSecretariatTestDecision(candidate),f=fixture(),raw={...candidate};
  const pending=confirmSecretariatOwnerDecision(session,candidate.grantId,raw,digest,f);raw.eventTitle="changed";
  assert.deepEqual(await pending,{decisionDigest:digest});assert.ok(f.statements.includes("commit"));assert.match(f.statements.at(-1)!,/clock_timestamp/);
  assert.equal(f.args[0]![0],candidate.grantId);assert.equal(f.args[0]![1],candidate.ownerSessionId);
  assert.equal(createHash("sha256").update(String(f.args[0]![2])).digest("hex"),digest);
  assert.equal(JSON.parse(String(f.args[0]![2])).eventTitle,candidate.eventTitle);
  const denied=fixture();
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,{...candidate,eventTitle:"changed"},digest,denied),{code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(denied.statements.length,0);
});

test("confirmation does not call SQL for a non-owner and treats a lost commit response as unconfirmed",async()=>{
  const digest=digestSecretariatTestDecision(candidate),denied=fixture();
  await assert.rejects(confirmSecretariatOwnerDecision({...session,source:"headers"} as AppSession,candidate.grantId,candidate,digest,denied),{code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(denied.statements.length,0);
  const lost=fixture(true);
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digest,lost),{code:"SECRETARIAT_CONFIRMATION_UNCONFIRMED"});
  const missing=fixture("missing");
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digest,missing),{code:"SECRETARIAT_CONFIRMATION_UNCONFIRMED"});
});

test("confirmation refuses an ambient transaction that could later roll back",async()=>{
  const f=fixture(),outer={execute:async()=>undefined,query:async()=>[],queryOne:async()=>null} as TenantTransaction;
  await runWithTenantTransaction({workspaceId:session.workspaceId,actorId:session.userId},outer,async()=>{
    await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digestSecretariatTestDecision(candidate),f),
      {code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  });
  assert.equal(f.statements.length,0);
});

test("the owner form requires one explicit confirmation and exact displayed candidate",async()=>{
  const digest=digestSecretariatTestDecision(candidate),form=new FormData();
  form.set("candidate",JSON.stringify(candidate));form.set("digest",digest);
  const absent=fixture();await assert.rejects(confirmSecretariatOwnerForm(session,candidate.grantId,form,absent),{code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(absent.statements.length,0);
  form.set("confirmTest","yes");const accepted=fixture();
  assert.deepEqual(await confirmSecretariatOwnerForm(session,candidate.grantId,form,accepted),{decisionDigest:digest});
  form.append("confirmTest","yes");const duplicate=fixture();
  await assert.rejects(confirmSecretariatOwnerForm(session,candidate.grantId,form,duplicate),{code:"SECRETARIAT_CONFIRMATION_UNAVAILABLE"});
  assert.equal(duplicate.statements.length,0);
});

test("DB clock deadline is checked before and after the confirmed owner commit",async()=>{
  const digest=digestSecretariatTestDecision(candidate),before=fixture(false,"before");
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digest,before),{code:"SECRETARIAT_CONFIRMATION_UNCONFIRMED"});
  assert.equal(before.statements.includes("commit"),false);assert.ok(before.statements.includes("rollback"));
  const after=fixture(false,"after");
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digest,after),{code:"SECRETARIAT_CONFIRMATION_COMMITTED_EXPIRED"});
  assert.ok(after.statements.includes("commit"));assert.equal(after.statements.includes("rollback"),false);
  const unavailable=fixture(false,"posterror");
  await assert.rejects(confirmSecretariatOwnerDecision(session,candidate.grantId,candidate,digest,unavailable),{code:"SECRETARIAT_CONFIRMATION_UNCONFIRMED"});
  assert.ok(unavailable.statements.includes("commit"));assert.equal(unavailable.statements.includes("rollback"),false);
  assert.deepEqual(unavailable.releases,[true]);
});

test("protected candidate address is returned only after deadline-checked commit",async()=>{
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const viewCandidate={...candidate,testRecipientDigest:createHash("sha256").update(email).digest("hex")};
  const view={candidate:viewCandidate,recipientEmail:email,validUntil:"2026-12-11T09:04:00.000Z"};
  const ok=fixture(false,undefined,view),result=await readSecretariatOwnerCandidate(session,candidate.grantId,ok);
  assert.equal(result.recipientEmail,email);assert.equal("validUntil" in result,false);assert.ok(ok.statements.includes("commit"));
  for(const [fixtureView,mode] of [[{candidate:viewCandidate,recipientEmail:email},undefined],[view,"before"],[view,"after"]] as const){
    const f=fixture(false,mode,fixtureView);
    await assert.rejects(readSecretariatOwnerCandidate(session,candidate.grantId,f),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
  }
});
