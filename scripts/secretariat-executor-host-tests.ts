import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "@neondatabase/serverless";
import { CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT, CRM_MACHINE_WORKSPACE_ID, type CrmMachineAuthOptions } from "../src/lib/crm-machine-auth";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { digestSecretariatTestDecision, matchesExternalPilotDecision, parseSecretariatTestDecision } from "../src/lib/booking/secretariat-decision-contract";
import { bindSecretariatExecutorWorkload, bindInvitationDispatch, claimSecretariatBookingConfirmation, claimSecretariatBookingHold, issueSecretariatSession, reconcileSecretariatSessionStatus, requestSecretariatSessionReview, requestSecretariatRefreshReview, startSecretariatRefresh, withSecretariatExecutorTransaction } from "../src/lib/booking/secretariat-executor-transaction";
import { snapshotSecretariatBookingDispatch } from "../src/lib/booking/secretariat-booking-payload";
import { secretariatSessionRequestBytes, snapshotSecretariatSessionRequest, verifySecretariatSessionRequest } from "../src/lib/booking/secretariat-session-contract";
import { snapshotSecretariatSessionReview } from "../src/lib/booking/secretariat-session-review-contract";
import { studioEnquiryProject } from "../src/lib/studio-enquiry-contract";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const rsa=generateKeyPairSync("rsa",{modulusLength:2048}), signing=generateKeyPairSync("ed25519");
const reviewSigning=generateKeyPairSync("ed25519"),reviewKey=reviewSigning.publicKey.export({format:"der",type:"spki"}).toString("base64url");
const publicKey=signing.publicKey.export({format:"der",type:"spki"});
const now=Math.floor(Date.now()/1000), encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString("base64url");
const testRecipient=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
const candidate={contractVersion:"crm-secretariat-booking-test-decision-v2",mode:"test",grantId:id(1),decisionId:id(2),principalId:id(3),
  delegationKeyDigest:createHash("sha256").update(publicKey).digest("hex"),ownerUserId:id(20),ownerIdentityId:id(21),ownerSessionId:id(22),
  ownerPreparedAt:"2026-12-11T09:00:00.000Z",workspaceId:CRM_MACHINE_WORKSPACE_ID,projectId:id(5),actorUserId:id(6),sourceGrantId:id(7),
  originalOperationId:id(8),originalRevision:1,originalPayloadHash:"a".repeat(64),originalLeadId:id(9),originalSubmissionId:id(10),
  originalContactId:id(11),originalAcceptedAt:"2026-12-01T10:00:00.000Z",targetContactId:id(12),organizerId:id(13),publicationId:id(14),publicationRevision:1,
  appointmentTypeId:id(15),connectionId:id(16),connectionRevision:1,calendarId:"synthetic-calendar",appointmentKind:"teams",eventTitle:"Synthetischer Termin",organizerName:"Synthetischer Organisator",testRecipientDigest:createHash("sha256").update(testRecipient).digest("hex"),testConsent:true,
  selectedStart:"2026-12-11T10:00:00.000Z",selectedEnd:"2026-12-11T10:30:00.000Z",availabilityDate:"2026-12-11",timeZone:"Europe/Vienna",
  consentReference:id(17),summaryDigest:crmPayloadDigest({kind:"teams",location:"",startsAt:"2026-12-11T10:00:00.000Z",timeZone:"Europe/Vienna"}),holdKey:id(18),receiverDeploymentId:"dpl_synthetic",receiverRevision:"c".repeat(40),
  notBefore:"2026-12-11T09:00:00.000Z",expiresAt:"2026-12-11T09:30:00.000Z"};
const receiver={NODE_ENV:"test" as const,VERCEL:"1",VERCEL_ENV:"production",VERCEL_PROJECT_ID:studioEnquiryProject,
  VERCEL_DEPLOYMENT_ID:candidate.receiverDeploymentId,VERCEL_GIT_COMMIT_SHA:candidate.receiverRevision};
const verifier:NonNullable<CrmMachineAuthOptions["verifier"]>=async token=>{
  const [header,payload,signature]=token.split(".");
  if(!header||!payload||!signature||!verify("RSA-SHA256",Buffer.from(`${header}.${payload}`),rsa.publicKey,Buffer.from(signature,"base64url")))throw new Error("invalid");
  return {protectedHeader:JSON.parse(Buffer.from(header,"base64url").toString()),payload:JSON.parse(Buffer.from(payload,"base64url").toString())} as never;
};
function token(expiresAt=now+60,wrongKey=false){
  const header=encode({alg:"RS256",typ:"JWT",kid:"synthetic"});
  const payload=encode({iss:CRM_MACHINE_ISSUER,aud:CRM_MACHINE_AUDIENCE,sub:CRM_MACHINE_SUBJECT,project_id:CRM_MACHINE_PROJECT_ID,
    owner_id:CRM_MACHINE_OWNER_ID,environment:CRM_MACHINE_ENVIRONMENT,iat:now,nbf:now,exp:expiresAt,jti:id(31)});
  const key=wrongKey?generateKeyPairSync("rsa",{modulusLength:2048}).privateKey:rsa.privateKey;
  return `${header}.${payload}.${sign("RSA-SHA256",Buffer.from(`${header}.${payload}`),key).toString("base64url")}`;
}
function fixture(settings:{principal?:string;source?:boolean;payload?:boolean;expireAfterConsume?:boolean;expireAfterReview?:boolean;expireAfterCommit?:boolean;payloadWait?:()=>Promise<void>;sessionStatus?:string;issueStatus?:string;failCommit?:boolean;reviewKey?:string|null;reviewResult?:unknown;holdResult?:unknown;startResult?:unknown;clock?:"before"|"after"|"after-error"}={}){
  const statements:string[]=[],payloadArgs:unknown[][]=[],statusArgs:unknown[][]=[],issueArgs:unknown[][]=[],reviewArgs:unknown[][]=[],holdArgs:unknown[][]=[],startArgs:unknown[][]=[];let consumed=false,clockCalls=0;
  const client={query:async(sql:string,args:unknown[]=[])=>{
    statements.push(sql);
    if(sql.includes("as safe"))return {rows:[{safe:true}]};
    if(sql.includes("executor_principal("))return {rows:[{principal_id:settings.principal??candidate.principalId,workspace_id:candidate.workspaceId,actor_user_id:candidate.actorUserId}]};
    if(sql.includes("set_config('app."))return {rows:[{tenant:args[0],actor:args[1]}]};
    if(sql.includes("executor_source("))return {rows:[{allowed:settings.source!==false}]};
    if(sql.includes("executor_lock("))return {rows:[{key:publicKey.toString("base64url")}]};
    if(sql.includes("executor_check_payload(")){payloadArgs.push(args);await settings.payloadWait?.();return {rows:[{allowed:settings.payload!==false}]};}
    if(sql.includes("executor_session_status(")){statusArgs.push(args);return {rows:[{status:settings.sessionStatus??"MATCHED"}]};}
    if(sql.includes("executor_issue_session(")){issueArgs.push(args);return {rows:[{status:settings.issueStatus??"CREATED"}]};}
    if(sql.includes("secretariat_session_review_lock("))return {rows:[{key:settings.reviewKey===undefined?reviewKey:settings.reviewKey}]};
    if(sql.includes("crm_booking_refresh_review_lock("))return {rows:[{key:settings.reviewKey===undefined?reviewKey:settings.reviewKey}]};
    if(sql.includes("crm_booking_refresh_review_request(")){reviewArgs.push(args);if(settings.expireAfterReview)Date.now=()=>((now+31)*1000);
      return {rows:[{result:settings.reviewResult??{status:"CREATED",taskId:id(60)}}]};}
    if(sql.includes("crm_booking_refresh_start_lock("))return {rows:[{key:settings.reviewKey===undefined?reviewKey:settings.reviewKey}]};
    if(sql.includes("crm_booking_refresh_start(")){startArgs.push(args);return {rows:[{result:settings.startResult??
      {status:"CREATED",attemptId:id(52),validUntil:new Date((now+30)*1000).toISOString()}}]};}
    if(sql.includes("clock_timestamp() <")){clockCalls++;if(settings.clock==="after-error"&&clockCalls===2)throw new Error("clock unavailable");
      return {rows:[{valid:settings.clock==="before"?false:settings.clock==="after"?clockCalls===1:true}]};}
    if(sql.includes("secretariat_session_review_request(")){reviewArgs.push(args);if(settings.expireAfterReview)Date.now=()=>((now+31)*1000);
      return {rows:[{result:settings.reviewResult??{status:"CREATED",taskId:id(60)}}]};}
    if(sql.includes("crm_secretariat_bind_dispatch("))return {rows:[{bound:true}]};
    if(sql.includes("executor_claim_confirm(")){holdArgs.push(args);return {rows:[{result:settings.holdResult??
      {claimed:true,operationId:id(61),coreKey:id(62),bookingId:args[5],state:"attempting",errorCode:null}}]};}
    if(sql.includes("executor_claim_hold(")){holdArgs.push(args);return {rows:[{result:settings.holdResult??
      {claimed:true,operationId:id(61),coreKey:id(62),bookingId:null,state:"attempting",errorCode:null}}]};}
    if(sql.includes("executor_consume(")){const accepted=!consumed;consumed=true;
      if(settings.expireAfterConsume)Date.now=()=>((now+31)*1000);return {rows:[{accepted}]};}
    if(sql==="commit"&&settings.failCommit)throw new Error("synthetic lost acknowledgement");
    if(sql==="commit"&&settings.expireAfterCommit)Date.now=()=>((now+31)*1000);
    return {rows:[],command:sql==="commit"?"COMMIT":undefined};
  },release:()=>undefined} as unknown as PoolClient;
  return {pool:{connect:async()=>client},databaseName:"synthetic",statements,payloadArgs,statusArgs,issueArgs,reviewArgs,holdArgs,startArgs,
    auth:{receiver,machineAuth:{env:{NODE_ENV:"test" as const,VERCEL_ENV:"production",CRM_MACHINE_AUTH_ENABLED:"1"},now:new Date(now*1000),verifier}}};
}
test("refresh start commits exactly the signed pending attempt and checks DB clock on both sides",async()=>{
  const start={action:"refresh_start",body:{startGrantId:id(50),connectionId:id(51),refreshAttemptId:id(52),connectionRevision:3}};
  const proof=encode({nonce:id(53),issuedAt:now,expiresAt:now+30,requestHash:crmPayloadDigest(start)});
  const signature=sign(null,Buffer.from(`crm-secretariat-refresh-start-v1.${id(50)}.${proof}`),reviewSigning.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),start,proof,signature};
  const f=fixture(),pending=startSecretariatRefresh(input,f);start.body.connectionRevision=4;
  assert.deepEqual(await pending,{status:"CREATED",attemptId:id(52)});
  assert.equal(f.startArgs.length,1);assert.equal(f.startArgs[0]![4],3);assert.equal(f.startArgs[0]![7],reviewKey);
  assert.equal(JSON.parse(String(f.startArgs[0]![8])).body.connectionRevision,3);
  assert.equal(f.statements.filter(sql=>sql.includes("clock_timestamp() <")).length,2);
  assert.ok(f.statements.indexOf("commit")>f.statements.findIndex(sql=>sql.includes("crm_booking_refresh_start(")));
});
test("refresh start never returns authority for unknown, expired, changed or replayed attempts",async()=>{
  const start={action:"refresh_start",body:{startGrantId:id(50),connectionId:id(51),refreshAttemptId:id(52),connectionRevision:3}};
  const proof=encode({nonce:id(53),issuedAt:now,expiresAt:now+30,requestHash:crmPayloadDigest(start)});
  const signature=sign(null,Buffer.from(`crm-secretariat-refresh-start-v1.${id(50)}.${proof}`),reviewSigning.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),start,proof,signature};
  for(const [f,error] of [[fixture({failCommit:true}),/COMMIT_UNKNOWN/],[fixture({clock:"before"}),/UNAVAILABLE/],
    [fixture({clock:"after"}),/COMMITTED_EXPIRED/],[fixture({clock:"after-error"}),/COMMITTED_UNCONFIRMED/],
    [fixture({startResult:{status:"REPLAY",attemptId:id(52),validUntil:new Date((now+30)*1000).toISOString()}}),/UNAVAILABLE/]] as const){
    await assert.rejects(startSecretariatRefresh(input,f),error);assert.equal(f.startArgs.length,1);
  }
  const bad=fixture();await assert.rejects(startSecretariatRefresh({...input,start:{...start,body:{...start.body,connectionRevision:4}}},bad));
  assert.equal(bad.startArgs.length,0);
});
function signed(request:unknown,expiry=now+30,nonce=id(30),decision=candidate){
  const proof=encode({nonce,issuedAt:now,expiresAt:expiry,decisionHash:digestSecretariatTestDecision(decision),requestHash:crmPayloadDigest(snapshotSecretariatBookingDispatch(request))});
  return {proof,signature:sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${candidate.grantId}.${proof}`),signing.privateKey).toString("base64url")};
}
test("external operator pins the original decision and both signed confirmation requests",()=>{
  const current={...candidate,notBefore:new Date((now-1)*1000).toISOString(),expiresAt:new Date((now+60)*1000).toISOString()};
  const confirmation=snapshotSecretariatBookingDispatch({action:"confirm",body:{bookingId:id(63),consent:true,
    summary:{startsAt:current.selectedStart,timeZone:current.timeZone,kind:"teams",location:""}}});
  const input={candidate:parseSecretariatTestDecision(current),confirmation,claim:signed(confirmation,now+30,id(30),current),
    dispatch:signed(confirmation,now+30,id(31),current)};
  const config={decisionHash:digestSecretariatTestDecision(current),publicKey:publicKey.toString("base64url")};
  const allowed=(value=input,authority=config)=>matchesExternalPilotDecision(value,JSON.stringify(authority),now*1000);
  assert.ok(allowed());
  for(const changed of [{calendarId:"other"}, {testRecipientDigest:"0".repeat(64)}, {originalOperationId:id(99)}])
    assert.equal(allowed({...input,candidate:{...input.candidate,...changed}}),false);
  assert.equal(allowed({...input,dispatch:input.claim}),false);
  assert.equal(allowed(input,{...config,publicKey:reviewKey}),false);
  assert.equal(matchesExternalPilotDecision(input,undefined,now*1000),false);
  assert.equal(matchesExternalPilotDecision(input,JSON.stringify(config),(now+60)*1000),false);
});
test("refresh review binds OIDC, locked review key and exact request in one committed transaction",async()=>{
  const review={action:"refresh_review",body:{reviewGrantId:id(50),connectionId:id(51),refreshAttemptId:id(52)}};
  const proof=encode({nonce:id(53),issuedAt:now,expiresAt:now+30,requestHash:crmPayloadDigest(review)});
  const signature=sign(null,Buffer.from(`crm-secretariat-refresh-review-v1.${id(50)}.${proof}`),reviewSigning.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),review,proof,signature};
  const f=fixture(),pending=requestSecretariatRefreshReview(input,f);review.body.connectionId=id(99);
  assert.deepEqual(await pending,{status:"CREATED",taskId:id(60)});
  assert.equal(f.reviewArgs.length,1);assert.equal(f.reviewArgs[0]![2],id(51));assert.equal(f.reviewArgs[0]![6],reviewKey);
  assert.equal(JSON.parse(String(f.reviewArgs[0]![7])).body.connectionId,id(51));
  assert.ok(f.statements.indexOf("commit")>f.statements.findIndex(sql=>sql.includes("crm_booking_refresh_review_request(")));
});
test("refresh review rejects wrong key, signed request changes, expiry and unknown commit without retry",async()=>{
  const review={action:"refresh_review",body:{reviewGrantId:id(50),connectionId:id(51),refreshAttemptId:id(52)}};
  const proof=encode({nonce:id(53),issuedAt:now,expiresAt:now+30,requestHash:crmPayloadDigest(review)});
  const signature=sign(null,Buffer.from(`crm-secretariat-refresh-review-v1.${id(50)}.${proof}`),reviewSigning.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),review,proof,signature};
  for(const [f,current] of [[fixture({reviewKey:publicKey.toString("base64url")}),input],
    [fixture(),{...input,review:{...review,body:{...review.body,connectionId:id(99)}}}]] as const){
    await assert.rejects(requestSecretariatRefreshReview(current,f));assert.equal(f.reviewArgs.length,0);
  }
  const lost=fixture({failCommit:true});await assert.rejects(requestSecretariatRefreshReview(input,lost),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  assert.equal(lost.reviewArgs.length,1);
  const clock=Date.now;
  try {const expired=fixture({expireAfterReview:true});await assert.rejects(requestSecretariatRefreshReview(input,expired));
    assert.ok(expired.statements.includes("rollback"));} finally {Date.now=clock;}
});
const mutableTestEnv:Record<string,string|undefined>=process.env;
const beforeNode=mutableTestEnv.NODE_ENV,beforeVercel=process.env.VERCEL_ENV,
  beforeRateSecret=process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET,beforeTrustedHeader=process.env.NOVALURE_TRUSTED_CLIENT_IP_HEADER;
mutableTestEnv.NODE_ENV="test";delete process.env.VERCEL_ENV;
process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET="synthetic-test-secret-for-booking-budget-only";
process.env.NOVALURE_TRUSTED_CLIENT_IP_HEADER="x-synthetic-proxy-ip";
test.after(()=>{if(beforeNode===undefined)delete mutableTestEnv.NODE_ENV;else mutableTestEnv.NODE_ENV=beforeNode;
  if(beforeVercel===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=beforeVercel;
  if(beforeRateSecret===undefined)delete process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET;else process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET=beforeRateSecret;
  if(beforeTrustedHeader===undefined)delete process.env.NOVALURE_TRUSTED_CLIENT_IP_HEADER;else process.env.NOVALURE_TRUSTED_CLIENT_IP_HEADER=beforeTrustedHeader;});

test("synthetic signed workload resolves the exact principal and rejects replay",async()=>{
  const f=fixture(),request={action:"availability",body:{date:candidate.availabilityDate}},proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.deepEqual(await bound.verifyAndConsume(proof.proof,proof.signature,request),request);
    assert.equal(await bound.verifyAndConsume(proof.proof,proof.signature,request),null);
  },f);
  assert.ok(f.statements.some(sql=>sql.includes("executor_principal(")));
  assert.ok(f.statements.some(sql=>sql.includes("executor_source(")));
});

test("invalid workload signature, foreign principal or denied source fail closed",async()=>{
  for(const [settings,bearer] of [[{},token(now+60,true)],[{principal:id(99)},token()],[{source:false},token()]] as const){
    const f=fixture(settings);
    await assert.rejects(withSecretariatExecutorTransaction(tx=>bindSecretariatExecutorWorkload(tx,
      new Request("https://example.invalid",{headers:{authorization:`Bearer ${bearer}`}}),candidate,id(40)),f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
    assert.ok(f.statements.includes("rollback"));
  }
});

test("a changed action cannot consume the signed nonce",async()=>{
  const f=fixture(),proof=signed({action:"availability",body:{date:candidate.availabilityDate}});
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.equal(await bound.verifyAndConsume(proof.proof,proof.signature,{action:"status",body:{bookingId:id(24)}}),null);
  },f);
  assert.equal(f.statements.some(sql=>sql.includes("executor_consume(")&&!sql.includes("as safe")),false);
});

test("a valid signature cannot select a different grant date or slot",async()=>{
  const f=fixture(),request={action:"availability",body:{date:"2026-12-12"}},proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.equal(await bound.verifyAndConsume(proof.proof,proof.signature,request),null);
  },f);
  assert.equal(f.statements.some(sql=>sql.includes("executor_consume(")&&!sql.includes("as safe")),false);
});

test("even a valid signature cannot replace the decision's test recipient",async()=>{
  const other=["OTHER",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const request={action:"hold",body:{startsAt:candidate.selectedStart,recipientEmail:other,recipientName:"",idempotencyKey:candidate.holdKey}};
  const f=fixture(),proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.equal(await bound.verifyAndConsume(proof.proof,proof.signature,request),null);
  },f);
  assert.equal(f.payloadArgs.length,0);assert.equal(f.holdArgs.length,0);
});

test("the actual hold payload reaches the DB check only as a recipient digest",async()=>{
  const f=fixture(),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@");
  const request={action:"hold",body:{startsAt:candidate.selectedStart,recipientEmail:email,recipientName:"",idempotencyKey:candidate.holdKey}},proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.ok(await bound.verifyAndConsume(proof.proof,proof.signature,request));
  },f);
  assert.equal(f.payloadArgs.length,1);assert.equal(f.payloadArgs[0]![3],id(40));
  assert.equal(f.payloadArgs[0]![8],createHash("sha256").update(email.toLowerCase()).digest("hex"));
  assert.equal(JSON.stringify(f.payloadArgs).toLowerCase().includes(email.toLowerCase()),false);
});

test("caller mutation while payload SQL waits cannot change the signed dispatch",async()=>{
  let ready!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>{ready=resolve;}),waiting=new Promise<void>(resolve=>{release=resolve;});
  const f=fixture({payloadWait:async()=>{ready();await waiting;}}),email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@");
  const request={action:"hold",body:{startsAt:candidate.selectedStart,recipientEmail:email,recipientName:"",idempotencyKey:candidate.holdKey}},proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    const pending=bound.verifyAndConsume(proof.proof,proof.signature,request);await entered;
    request.body.recipientEmail=["OTHER",["EXAMPLE","INVALID"].join(".")].join("@");release();
    const checked=await pending;assert.equal(checked?.action,"hold");
    if(checked?.action==="hold")assert.equal(checked.body.recipientEmail,email.toLowerCase());
  },f);
  assert.equal(f.payloadArgs[0]![8],createHash("sha256").update(email.toLowerCase()).digest("hex"));
});

test("a denied payload never consumes a nonce",async()=>{
  const f=fixture({payload:false}),request={action:"availability",body:{date:candidate.availabilityDate}},proof=signed(request);
  await withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,id(40));
    assert.equal(await bound.verifyAndConsume(proof.proof,proof.signature,request),null);
  },f);
  assert.equal(f.statements.some(sql=>sql.includes("executor_consume(")&&!sql.includes("as safe")),false);
});

test("OIDC expiry after the callback rolls back before commit",async()=>{
  const f=fixture(),original=Date.now;
  try{
    await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
      await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token(now+60)}`}}),candidate,id(40));
      Date.now=()=>((now+61)*1000);
    },f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  }finally{Date.now=original;}
  assert.ok(f.statements.includes("rollback"));assert.equal(f.statements.includes("commit"),false);
});

test("proof expiry after nonce consumption rolls back even if OIDC remains valid",async()=>{
  const f=fixture(),original=Date.now,request={action:"availability",body:{date:candidate.availabilityDate}},proof=signed(request,now+30);
  try{
    await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
      const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token(now+60)}`}}),candidate,id(40));
      assert.ok(await bound.verifyAndConsume(proof.proof,proof.signature,request));
      Date.now=()=>((now+31)*1000);
    },f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  }finally{Date.now=original;}
  assert.ok(f.statements.includes("rollback"));assert.equal(f.statements.includes("commit"),false);
});

test("proof expiry while the consume response is pending rolls back without returning a dispatch",async()=>{
  const f=fixture({expireAfterConsume:true}),original=Date.now,request={action:"availability",body:{date:candidate.availabilityDate}},proof=signed(request,now+30);
  try{
    await assert.rejects(withSecretariatExecutorTransaction(async tx=>{
      const bound=await bindSecretariatExecutorWorkload(tx,new Request("https://example.invalid",{headers:{authorization:`Bearer ${token(now+60)}`}}),candidate,id(40));
      await bound.verifyAndConsume(proof.proof,proof.signature,request);
    },f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  }finally{Date.now=original;}
  assert.ok(f.statements.includes("rollback"));assert.equal(f.statements.includes("commit"),false);
});

test("session issuance and recovery sign the exact operation, session and token hash",()=>{
  const request={action:"session",body:{operationId:id(40),sessionId:id(41),tokenHash:"d".repeat(64)}};
  const requestHash=crmPayloadDigest(snapshotSecretariatSessionRequest(request));
  assert.equal(createHash("sha256").update(secretariatSessionRequestBytes(request)).digest("hex"),requestHash);
  const proof=encode({nonce:id(30),issuedAt:now,expiresAt:now+30,decisionHash:digestSecretariatTestDecision(candidate),requestHash});
  const signature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${candidate.grantId}.${proof}`),signing.privateKey).toString("base64url");
  const context={candidate,publicKey:publicKey.toString("base64url"),proof,signature,nowSeconds:now};
  const verified=verifySecretariatSessionRequest({...context,request});assert.ok(verified);
  assert.ok(Object.isFrozen(verified.request));assert.ok(Object.isFrozen(verified.request.body));
  for(const changed of [{...request,action:"session_status"},{...request,body:{...request.body,operationId:id(42)}},
    {...request,body:{...request.body,sessionId:id(42)}},{...request,body:{...request.body,tokenHash:"e".repeat(64)}},
    {...request,body:{...request.body,token:"not-accepted"}}])
    assert.equal(verifySecretariatSessionRequest({...context,request:changed}),null);
  request.body.sessionId=id(42);assert.equal(verified.request.body.sessionId,id(41));
});

test("session recovery returns only committed, signed exact status and never returns a token",async()=>{
  const status={action:"session_status",body:{operationId:id(40),sessionId:id(41),tokenHash:"d".repeat(64)}};
  const makeProof=(request:unknown)=>{
    const proof=encode({nonce:id(30),issuedAt:now,expiresAt:now+30,decisionHash:digestSecretariatTestDecision(candidate),
      requestHash:crmPayloadDigest(snapshotSecretariatSessionRequest(request))});
    return {proof,signature:sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${candidate.grantId}.${proof}`),signing.privateKey).toString("base64url")};
  };
  for(const expected of ["MATCHED","CONFLICT","UNAVAILABLE"] as const){
    const f=fixture({sessionStatus:expected}),proof=makeProof(status);
    const result=await reconcileSecretariatSessionStatus({request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,status,...proof},f);
    assert.equal(result,expected);assert.equal(f.statements.at(-1),"commit");
    assert.deepEqual(f.statusArgs[0]!.slice(3),[id(40),id(41),status.body.tokenHash]);
  }
  const changed=fixture(),proof=makeProof(status);
  await assert.rejects(reconcileSecretariatSessionStatus({request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,
    status:{...status,body:{...status.body,tokenHash:"e".repeat(64)}},...proof},changed),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(changed.statusArgs.length,0);assert.ok(changed.statements.includes("rollback"));
  const lost=fixture({failCommit:true});
  await assert.rejects(reconcileSecretariatSessionStatus({request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,status,...proof},lost),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
});

test("session issue sends signed canonical references only and returns after commit",async()=>{
  const f=fixture(),rawToken=randomBytes(32).toString("base64url"),tokenHash=createHash("sha256").update(rawToken).digest("hex");
  const issue={action:"session",body:{operationId:id(40),sessionId:id(41),tokenHash}};
  const proof=encode({nonce:id(30),issuedAt:now,expiresAt:now+30,decisionHash:digestSecretariatTestDecision(candidate),
    requestHash:crmPayloadDigest(snapshotSecretariatSessionRequest(issue))});
  const signature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${candidate.grantId}.${proof}`),signing.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`,"x-synthetic-proxy-ip":"192.0.2.1","x-forwarded-for":"192.0.2.99"}}),candidate,issue,proof,signature};
  const pending=issueSecretariatSession(input,f);
  input.request.headers.set("x-synthetic-proxy-ip","192.0.2.2");
  assert.equal(await pending,"CREATED");assert.equal(f.statements.at(-1),"commit");
  const expectedIpHash=createHmac("sha256","synthetic-test-secret-for-booking-budget-only")
    .update("novalure-auth-booking-channel-ip-v1\0").update("192.0.2.1").digest("hex");
  assert.deepEqual(f.issueArgs[0]!.slice(5),[id(40),id(41),tokenHash,expectedIpHash]);
  assert.equal(JSON.stringify(f.issueArgs).includes(rawToken),false);
  assert.equal(createHash("sha256").update(String(f.issueArgs[0]![4])).digest("hex"),crmPayloadDigest(issue));
  const spoofed=fixture();
  const spoofedRequest=new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`,"x-forwarded-for":"192.0.2.99"}});
  assert.equal(await issueSecretariatSession({...input,request:spoofedRequest},spoofed),"CREATED");
  const unavailableIpHash=createHmac("sha256","synthetic-test-secret-for-booking-budget-only")
    .update("novalure-auth-booking-channel-ip-v1\0").update("unavailable").digest("hex");
  assert.equal(spoofed.issueArgs[0]![8],unavailableIpHash);
  const changed=fixture();
  await assert.rejects(issueSecretariatSession({...input,issue:{...issue,body:{...issue.body,sessionId:id(42)}}},changed),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(changed.issueArgs.length,0);assert.ok(changed.statements.includes("rollback"));
  const lost=fixture({failCommit:true});
  await assert.rejects(issueSecretariatSession(input,lost),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  const status={action:"session_status",body:{...issue.body}},statusProof=encode({nonce:id(31),issuedAt:now,expiresAt:now+30,
    decisionHash:digestSecretariatTestDecision(candidate),requestHash:crmPayloadDigest(snapshotSecretariatSessionRequest(status))});
  const statusSignature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${candidate.grantId}.${statusProof}`),signing.privateKey).toString("base64url");
  const readback=fixture({sessionStatus:"MATCHED"});
  assert.equal(await reconcileSecretariatSessionStatus({request:input.request,candidate,status,proof:statusProof,signature:statusSignature},readback),"MATCHED");
  assert.equal(readback.issueArgs.length,0);
});

test("session issue fails closed when the existing budget HMAC secret is absent",async()=>{
  const previous=process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET;
  delete process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET;
  const issue={action:"session",body:{operationId:id(40),sessionId:id(41),tokenHash:"d".repeat(64)}};
  const f=fixture();
  try {await assert.rejects(issueSecretariatSession({request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,issue,proof:"",signature:""},f),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);}
  finally {process.env.NOVALURE_AUTH_RATE_LIMIT_SECRET=previous;}
  assert.equal(f.statements.length,0);
});

test("review task binds a separate signature to the actual request and returns only after commit",async()=>{
  const review={action:"session_review",body:{reviewGrantId:id(50),operationId:id(40),sessionId:id(41)}};
  const proof=encode({nonce:id(30),issuedAt:now,expiresAt:now+30,decisionHash:digestSecretariatTestDecision(candidate),
    requestHash:crmPayloadDigest(snapshotSecretariatSessionReview(review))});
  const signature=sign(null,Buffer.from(`crm-secretariat-session-review-v1.${id(50)}.${proof}`),reviewSigning.privateKey).toString("base64url");
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),candidate,review,proof,signature};
  const f=fixture(),pending=requestSecretariatSessionReview(input,f);
  review.body.operationId=id(42);
  assert.deepEqual(await pending,{status:"CREATED",taskId:id(60)});assert.equal(f.statements.at(-1),"commit");
  assert.equal(f.reviewArgs[0]![5],id(40));assert.equal(JSON.parse(String(f.reviewArgs[0]![8])).body.operationId,id(40));
  const altered=fixture();
  await assert.rejects(requestSecretariatSessionReview(input,altered),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(altered.reviewArgs.length,0);assert.ok(altered.statements.includes("rollback"));
  const sameKey=fixture({reviewKey:publicKey.toString("base64url")});review.body.operationId=id(40);
  await assert.rejects(requestSecretariatSessionReview(input,sameKey),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(sameKey.reviewArgs.length,0);
  const missingKey=fixture({reviewKey:null});
  await assert.rejects(requestSecretariatSessionReview(input,missingKey),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(missingKey.reviewArgs.length,0);
  const lost=fixture({failCommit:true});
  await assert.rejects(requestSecretariatSessionReview(input,lost),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  const retryProof=encode({nonce:id(31),issuedAt:now,expiresAt:now+30,decisionHash:digestSecretariatTestDecision(candidate),
    requestHash:crmPayloadDigest(snapshotSecretariatSessionReview(review))});
  const retrySignature=sign(null,Buffer.from(`crm-secretariat-session-review-v1.${id(50)}.${retryProof}`),reviewSigning.privateKey).toString("base64url");
  const retry=fixture({reviewResult:{status:"REPLAY",taskId:id(60)}});
  assert.deepEqual(await requestSecretariatSessionReview({...input,proof:retryProof,signature:retrySignature},retry),{status:"REPLAY",taskId:id(60)});
  assert.equal(retry.reviewArgs[0]![6],id(31));
  const malformed=fixture({reviewResult:{status:"CREATED",taskId:id(60),unexpected:"synthetic"}});
  await assert.rejects(requestSecretariatSessionReview(input,malformed),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.ok(malformed.statements.includes("rollback"));
  const expired=fixture({expireAfterReview:true}),originalClock=Date.now;
  try {await assert.rejects(requestSecretariatSessionReview(input,expired),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);}
  finally {Date.now=originalClock;}
  assert.ok(expired.statements.includes("rollback"));assert.equal(expired.statements.includes("commit"),false);
});

test("hold claim uses the signed snapshot and never redispatches an existing operation",async()=>{
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@");
  const hold={action:"hold",body:{startsAt:candidate.selectedStart,recipientEmail:email,recipientName:"",idempotencyKey:candidate.holdKey}};
  const proof=signed(hold),input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),
    candidate,sessionId:id(40),hold,...proof};
  const f=fixture(),pending=claimSecretariatBookingHold(input,f);hold.body.recipientEmail="changed";
  assert.deepEqual(await pending,{status:"CLAIMED",operationId:id(61),coreKey:id(62)});assert.equal(f.statements.at(-1),"commit");
  assert.equal(f.holdArgs.length,1);const args=f.holdArgs[0]!;
  assert.equal(args[4],id(30));assert.equal(JSON.parse(String(args[5])).body.recipientEmail,email.toLowerCase());
  assert.equal(String(args[5]),`{"action":"hold","body":${String(args[6])}}`);
  assert.equal(createHash("sha256").update(String(args[5])).digest("hex"),crmPayloadDigest(snapshotSecretariatBookingDispatch({...hold,body:{...hold.body,recipientEmail:email}})));
  hold.body.recipientEmail=email;
  const previous=fixture({holdResult:{claimed:false,operationId:id(61),coreKey:id(62),bookingId:null,state:"unknown",errorCode:"OUTCOME_UNKNOWN"}});
  assert.deepEqual(await claimSecretariatBookingHold(input,previous),{status:"EXISTING",operationId:id(61),state:"unknown",bookingId:null});
  const denied=fixture({payload:false});await assert.rejects(claimSecretariatBookingHold(input,denied),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);
  assert.equal(denied.holdArgs.length,0);assert.ok(denied.statements.includes("rollback"));
  const lost=fixture({failCommit:true});await assert.rejects(claimSecretariatBookingHold(input,lost),/SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN/);
  const expired=fixture({expireAfterCommit:true}),originalClock=Date.now;
  try {await assert.rejects(claimSecretariatBookingHold(input,expired),/SECRETARIAT_EXECUTOR_COMMITTED_EXPIRED/);}
  finally {Date.now=originalClock;}
  assert.equal(expired.statements.at(-1),"commit");assert.equal(expired.statements.includes("rollback"),false);
  const malformed=fixture({holdResult:{claimed:true,operationId:id(61),coreKey:id(62),bookingId:null,state:"unknown",errorCode:null}});
  await assert.rejects(claimSecretariatBookingHold(input,malformed),/SECRETARIAT_EXECUTOR_UNAVAILABLE/);assert.ok(malformed.statements.includes("rollback"));
});

test("confirmation claim binds the signed booking and summary; replay yields no dispatch key",async()=>{
  const confirmation={action:"confirm",body:{bookingId:id(63),consent:true,summary:{
    startsAt:candidate.selectedStart,timeZone:candidate.timeZone,kind:"teams",location:""}}};
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),
    candidate,sessionId:id(40),confirmation,...signed(confirmation)};
  const f=fixture();
  assert.equal((await claimSecretariatBookingConfirmation(input,f)).status,"CLAIMED");
  const args=f.holdArgs[0]!;
  assert.equal(args[5],confirmation.body.bookingId);
  assert.equal(createHash("sha256").update(String(args[6])).digest("hex"),crmPayloadDigest(confirmation));
  assert.equal(createHash("sha256").update(String(args[8])).digest("hex"),candidate.summaryDigest);
  const existing=fixture({holdResult:{claimed:false,operationId:id(61),coreKey:id(62),bookingId:id(63),state:"unknown",errorCode:null}});
  assert.deepEqual(await claimSecretariatBookingConfirmation(input,existing),{status:"EXISTING",operationId:id(61),bookingId:id(63),state:"unknown"});
  const wrong=fixture();
  await assert.rejects(claimSecretariatBookingConfirmation({...input,confirmation:{...confirmation,body:{...confirmation.body,bookingId:id(64)}}},wrong));
  assert.equal(wrong.holdArgs.length,0);
});

test("dispatch receipt binds the fresh confirmation proof to the actual Graph invitation",async()=>{
  const confirmation={action:"confirm",body:{bookingId:id(63),consent:true,summary:{
    startsAt:candidate.selectedStart,timeZone:candidate.timeZone,kind:"teams",location:""}}};
  const input={request:new Request("https://example.invalid",{headers:{authorization:`Bearer ${token()}`}}),
    candidate,sessionId:id(40),confirmation,...signed(confirmation)};
  const facts={subject:candidate.eventTitle,start:candidate.selectedStart,end:candidate.selectedEnd,timeZone:"UTC",location:"",
    recipientHash:candidate.testRecipientDigest,recipientName:"",organizerId:candidate.organizerId,calendarId:candidate.calendarId,
    connectionId:candidate.connectionId,connectionRevision:candidate.connectionRevision,accountId:id(64),
    bookingMarker:candidate.workspaceId+":"+id(63),operationId:id(62),transactionId:createHash("sha256").update(candidate.workspaceId+":"+id(62)).digest("hex"),
    isOnlineMeeting:true,onlineMeetingProvider:"teamsForBusiness",attendeeCount:1} as const;
  const f=fixture(), receipt=await bindInvitationDispatch(input,id(40),id(63),id(62),facts,f);
  assert.equal(receipt.grantId,candidate.grantId);
  assert.equal(receipt.binding,crmPayloadDigest({domain:"secretariat-outlook-create-v1",decision:digestSecretariatTestDecision(candidate),
    confirmation:crmPayloadDigest(confirmation),proof:input.proof,signature:input.signature,graph:facts}));
  assert.equal(receipt.expiresAt,Math.min((now+30)*1000,Date.parse(candidate.expiresAt)));
  assert.equal(f.statements.at(-1),"commit");
  for(const changed of [{...facts,subject:"Changed"},{...facts,calendarId:"other"},{...facts,recipientHash:"b".repeat(64)}]){
    const denied=fixture();
    await assert.rejects(bindInvitationDispatch(input,id(40),id(63),id(62),changed,denied));
    assert.ok(!denied.statements.some(sql=>sql.startsWith("select public.crm_secretariat_bind_dispatch(")));
  }
});
