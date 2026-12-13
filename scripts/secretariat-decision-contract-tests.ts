import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { digestSecretariatTestDecision, secretariatTestDecisionBytes, verifySecretariatTestDecision } from "../src/lib/booking/secretariat-decision-contract";
import { verifySecretariatDecisionProof } from "../src/lib/booking/secretariat-decision-proof";
import { readSecretariatOwnerCandidate, validateSecretariatOwnerCandidate, validateSecretariatOwnerContact } from "../src/lib/booking/secretariat-owner-candidate";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { snapshotSecretariatBookingDispatch } from "../src/lib/booking/secretariat-booking-payload";
import type { AppSession } from "../src/lib/auth/session";
import {runWithTenantTransaction} from "../src/lib/db/transaction-context";
import type {TenantTransaction} from "../src/lib/db/tenant-client";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const candidate = {
  contractVersion:"crm-secretariat-booking-test-decision-v2",mode:"test",grantId:id(1),decisionId:id(2),principalId:id(3),delegationKeyDigest:"e".repeat(64),
  ownerUserId:id(20),ownerIdentityId:id(21),ownerSessionId:id(22),ownerPreparedAt:"2026-12-11T09:00:00.000Z",
  workspaceId:id(4),projectId:id(5),actorUserId:id(6),sourceGrantId:id(7),originalOperationId:id(8),originalRevision:1,
  originalPayloadHash:"a".repeat(64),originalLeadId:id(9),originalSubmissionId:id(10),originalContactId:id(11),
  originalAcceptedAt:"2026-12-01T10:00:00.000Z",targetContactId:id(12),organizerId:id(13),publicationId:id(14),publicationRevision:1,
  appointmentTypeId:id(15),connectionId:id(16),connectionRevision:1,calendarId:"synthetic-calendar",appointmentKind:"teams",eventTitle:"Synthetischer Termin",organizerName:"Synthetischer Organisator",testRecipientDigest:"d".repeat(64),testConsent:true,
  selectedStart:"2026-12-11T10:00:00.000Z",selectedEnd:"2026-12-11T10:30:00.000Z",availabilityDate:"2026-12-11",
  timeZone:"Europe/Vienna",consentReference:id(17),summaryDigest:"b".repeat(64),holdKey:id(18),
  receiverDeploymentId:"dpl_synthetic",receiverRevision:"c".repeat(40),notBefore:"2026-12-11T09:00:00.000Z",expiresAt:"2026-12-11T09:30:00.000Z",
};

test("the decision digest changes for selected material references and scope", () => {
  const original=digestSecretariatTestDecision(candidate);
  assert.equal(createHash("sha256").update(secretariatTestDecisionBytes(candidate)).digest("hex"),original);
  assert.deepEqual(secretariatTestDecisionBytes(candidate),secretariatTestDecisionBytes(Object.fromEntries(Object.entries(candidate).reverse())));
  for (const change of [{targetContactId:id(19)},{organizerId:id(19)},{selectedStart:"2026-12-11T10:01:00.000Z"},
    {consentReference:id(19)},{summaryDigest:"d".repeat(64)},{originalRevision:2},{receiverRevision:"d".repeat(40)},
    {ownerIdentityId:id(19)},{ownerSessionId:id(19)},{delegationKeyDigest:"f".repeat(64)},{publicationRevision:2},{eventTitle:"Anderer synthetischer Titel"},{organizerName:"Anderer Organisator"},{testRecipientDigest:"e".repeat(64)}])
    assert.notEqual(digestSecretariatTestDecision({...candidate,...change}),original);
  assert.equal(digestSecretariatTestDecision({...candidate}),original);
});

test("the shape requires test mode, valid references and bounded intervals", () => {
  const withoutTitle=Object.fromEntries(Object.entries(candidate).filter(([field])=>field!=="eventTitle"));
  assert.throws(()=>digestSecretariatTestDecision(withoutTitle),/SECRETARIAT_DECISION_INVALID/);
  const withoutConsent=Object.fromEntries(Object.entries(candidate).filter(([field])=>field!=="testConsent"));
  const withoutRecipient=Object.fromEntries(Object.entries(candidate).filter(([field])=>field!=="testRecipientDigest"));
  assert.throws(()=>digestSecretariatTestDecision(withoutConsent),/SECRETARIAT_DECISION_INVALID/);
  assert.throws(()=>digestSecretariatTestDecision(withoutRecipient),/SECRETARIAT_DECISION_INVALID/);
  for (const change of [{mode:"live"},{appointmentKind:"phone"},{consent:true},{recipientEmail:["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@")},
    {selectedEnd:candidate.selectedStart},{expiresAt:candidate.notBefore},{availabilityDate:"2026-02-31"},{publicationRevision:0},{eventTitle:""},{eventTitle:" ungetrimmt "},{organizerName:""},{organizerName:"synthetic@invalid"},{testConsent:false},{testRecipientDigest:"invalid"},
    {contractVersion:"crm-secretariat-booking-test-decision-v1"},
    {originalAcceptedAt:"2026-12-01T10:00:00Z"},{originalAcceptedAt:"0000-01-01T00:00:00.000Z"},
    {availabilityDate:"0000-01-01"},{receiverDeploymentId:"other"}])
    assert.throws(()=>digestSecretariatTestDecision({...candidate,...change}),/SECRETARIAT_DECISION_INVALID/);
});

test("the separate signature primitive binds the exact candidate digest", () => {
  const keys=generateKeyPairSync("ed25519"), der=keys.publicKey.export({format:"der",type:"spki"});
  const decision={...candidate,delegationKeyDigest:createHash("sha256").update(der).digest("hex")};
  const decisionHash=digestSecretariatTestDecision(decision), nowSeconds=1_796_980_000;
  const request={action:"availability",body:{date:"2026-12-11"}},requestHash=crmPayloadDigest(request);
  const proof=Buffer.from(JSON.stringify({nonce:id(23),issuedAt:nowSeconds,expiresAt:nowSeconds+60,decisionHash,requestHash})).toString("base64url");
  const signature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${decision.grantId}.${proof}`),keys.privateKey).toString("base64url");
  const input={grantId:decision.grantId,publicKey:der.toString("base64url"),proof,signature,decisionHash,requestHash,nowSeconds};
  assert.deepEqual(verifySecretariatDecisionProof(input),{nonce:id(23),expiresAt:nowSeconds+60});
  const oldDomainSignature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v1.${decision.grantId}.${proof}`),keys.privateKey).toString("base64url");
  assert.equal(verifySecretariatDecisionProof({...input,signature:oldDomainSignature}),null);
  const verified=verifySecretariatTestDecision({candidate:decision,request,publicKey:input.publicKey,proof,signature,nowSeconds});
  assert.deepEqual(verified,{nonce:id(23),expiresAt:nowSeconds+60,dispatch:request});
  assert.ok(Object.isFrozen(verified?.dispatch));assert.ok(Object.isFrozen(verified?.dispatch.body));
  request.body.date="2026-12-12";
  assert.equal(verified?.dispatch.action==="availability" && verified.dispatch.body.date,"2026-12-11");
  assert.equal(verifySecretariatTestDecision({candidate:decision,request:{action:"status",body:{bookingId:id(24)}},publicKey:input.publicKey,proof,signature,nowSeconds}),null);
  assert.equal(verifySecretariatDecisionProof({...input,decisionHash:digestSecretariatTestDecision({...decision,selectedStart:"2026-12-11T10:01:00.000Z"})}),null);
  assert.equal(verifySecretariatTestDecision({candidate:{...decision,selectedStart:"2026-12-11T10:01:00.000Z"},request,publicKey:input.publicKey,proof,signature,nowSeconds}),null);
  assert.equal(verifySecretariatTestDecision({candidate:{...decision,eventTitle:"Anderer synthetischer Titel"},request:{action:"availability",body:{date:"2026-12-11"}},publicKey:input.publicKey,proof,signature,nowSeconds}),null);
  const other=generateKeyPairSync("ed25519"),otherDer=other.publicKey.export({format:"der",type:"spki"});
  const otherSignature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${decision.grantId}.${proof}`),other.privateKey).toString("base64url");
  assert.ok(verifySecretariatDecisionProof({...input,publicKey:otherDer.toString("base64url"),signature:otherSignature}));
  assert.equal(verifySecretariatTestDecision({candidate:decision,request,publicKey:otherDer.toString("base64url"),proof,signature:otherSignature,nowSeconds}),null);
});

test("the signed request binds hold recipient, confirm summary and each status reference", () => {
  const keys=generateKeyPairSync("ed25519"),der=keys.publicKey.export({format:"der",type:"spki"});
  const decision={...candidate,delegationKeyDigest:createHash("sha256").update(der).digest("hex")};
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@");
  const alternate=["OTHER",["EXAMPLE","INVALID"].join(".")].join("@");
  const summary={startsAt:decision.selectedStart,timeZone:decision.timeZone,kind:"teams",location:""};
  const cases=[
    [{action:"hold",body:{startsAt:decision.selectedStart,recipientEmail:email,recipientName:"",idempotencyKey:decision.holdKey}},
      {action:"hold",body:{startsAt:decision.selectedStart,recipientEmail:alternate,recipientName:"",idempotencyKey:decision.holdKey}}],
    [{action:"confirm",body:{bookingId:id(24),consent:true,summary}},
      {action:"confirm",body:{bookingId:id(24),consent:true,summary:{...summary,timeZone:"UTC"}}}],
    [{action:"status",body:{bookingId:id(24)}},{action:"status",body:{bookingId:id(25)}}],
    [{action:"status",body:{idempotencyKey:decision.holdKey}},{action:"status",body:{idempotencyKey:id(25)}}],
  ];
  for(const [request,changed] of cases){
    const nowSeconds=1_796_980_000,decisionHash=digestSecretariatTestDecision(decision),requestHash=crmPayloadDigest(snapshotSecretariatBookingDispatch(request));
    const proof=Buffer.from(JSON.stringify({nonce:id(23),issuedAt:nowSeconds,expiresAt:nowSeconds+60,decisionHash,requestHash})).toString("base64url");
    const signature=sign(null,Buffer.from(`crm-secretariat-booking-test-decision-v2.${decision.grantId}.${proof}`),keys.privateKey).toString("base64url");
    const context={candidate:decision,publicKey:der.toString("base64url"),proof,signature,nowSeconds};
    assert.ok(verifySecretariatTestDecision({...context,request}));
    assert.equal(verifySecretariatTestDecision({...context,request:changed}),null);
  }
});

test("the owner candidate is a detached snapshot pinned to grant, owner, identity and session", () => {
  const owner={workspaceId:candidate.workspaceId,userId:candidate.ownerUserId,authIdentityId:candidate.ownerIdentityId,authSessionId:candidate.ownerSessionId};
  const raw={...candidate}, result=validateSecretariatOwnerCandidate(raw,owner,candidate.grantId);
  assert.equal(result.digest,digestSecretariatTestDecision(candidate));
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.candidate));
  raw.targetContactId=id(19);assert.equal(result.candidate.targetContactId,candidate.targetContactId);
  for(const changed of [{workspaceId:id(19)},{userId:id(19)},{authIdentityId:id(19)},{authSessionId:id(19)}])
    assert.throws(()=>validateSecretariatOwnerCandidate(candidate,{...owner,...changed},candidate.grantId),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
  assert.throws(()=>validateSecretariatOwnerCandidate(candidate,owner,id(19)),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
});

test("the protected owner view rejects a recipient not bound to the displayed candidate",()=>{
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const actual={...candidate,testRecipientDigest:createHash("sha256").update(email).digest("hex")};
  const owner={workspaceId:actual.workspaceId,userId:actual.ownerUserId,authIdentityId:actual.ownerIdentityId,authSessionId:actual.ownerSessionId};
  const result=validateSecretariatOwnerContact({candidate:actual,recipientEmail:email},owner,actual.grantId);
  assert.equal(result.recipientEmail,email);assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.candidate));
  for(const changed of [{candidate:actual,recipientEmail:email.toUpperCase()},
    {candidate:actual,recipientEmail:["OTHER",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase()},
    {candidate:actual,recipientEmail:email,consent:true},{candidate:actual}])
    assert.throws(()=>validateSecretariatOwnerContact(changed,owner,actual.grantId),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
});

test("the server read rejects non-owner and non-personal sessions before database access", async () => {
  const session={authenticated:true,source:"cookie",role:"owner",workspaceId:candidate.workspaceId,userId:candidate.ownerUserId,
    authIdentityId:candidate.ownerIdentityId,authSessionId:candidate.ownerSessionId} as unknown as AppSession;
  for(const change of [{authenticated:false},{source:"demo"},{source:"headers"},{role:"member"},
    {authIdentityId:undefined},{authSessionId:undefined},{serviceIdentity:{identityId:"synthetic"}}])
    await assert.rejects(readSecretariatOwnerCandidate({...session,...change} as AppSession,candidate.grantId),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
  const outer={execute:async()=>undefined,query:async()=>[],queryOne:async()=>null} as TenantTransaction;
  await runWithTenantTransaction({workspaceId:session.workspaceId,actorId:session.userId},outer,async()=>{
    await assert.rejects(readSecretariatOwnerCandidate(session,candidate.grantId),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
  });
});
