import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {isValidElement} from "react";
import test from "node:test";
import type {SecretariatTestDecision} from "../src/lib/booking/secretariat-decision-contract";
import {digestSecretariatTestDecision} from "../src/lib/booking/secretariat-decision-contract";
import {SecretariatOwnerDecision} from "../src/components/secretariat-owner-decision";

test("the owner view shows the test facts and requires explicit confirmation",()=>{
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
  const candidate={contractVersion:"crm-secretariat-booking-test-decision-v2",mode:"test",grantId:id(1),decisionId:id(2),principalId:id(3),
    delegationKeyDigest:"a".repeat(64),ownerUserId:id(4),ownerIdentityId:id(5),ownerSessionId:id(6),ownerPreparedAt:"2026-12-11T09:00:00.000Z",
    workspaceId:id(7),projectId:id(8),actorUserId:id(9),sourceGrantId:id(10),originalOperationId:id(11),originalRevision:1,
    originalPayloadHash:"b".repeat(64),originalLeadId:id(12),originalSubmissionId:id(13),originalContactId:id(14),originalAcceptedAt:"2026-12-01T10:00:00.000Z",
    targetContactId:id(15),organizerId:id(16),publicationId:id(17),publicationRevision:1,appointmentTypeId:id(18),connectionId:id(19),connectionRevision:1,
    calendarId:"synthetic-calendar",appointmentKind:"teams",eventTitle:"Synthetischer Termin",organizerName:"Synthetischer Organisator",
    testRecipientDigest:createHash("sha256").update(email).digest("hex"),testConsent:true,selectedStart:"2026-12-11T10:00:00.000Z",selectedEnd:"2026-12-11T10:30:00.000Z",
    availabilityDate:"2026-12-11",timeZone:"Europe/Vienna",consentReference:id(20),summaryDigest:"e".repeat(64),holdKey:id(21),
    receiverDeploymentId:"dpl_synthetic",receiverRevision:"c".repeat(40),notBefore:"2026-12-11T09:00:00.000Z",expiresAt:"2026-12-11T09:30:00.000Z"} as SecretariatTestDecision;
  const digest=digestSecretariatTestDecision(candidate),confirm=async()=>undefined;
  const tree=SecretariatOwnerDecision({candidate,recipientEmail:email,digest,confirm});
  const other=["OTHER",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  assert.throws(()=>SecretariatOwnerDecision({candidate,recipientEmail:other,digest,confirm}),{code:"SECRETARIAT_CANDIDATE_UNAVAILABLE"});
  assert.throws(()=>SecretariatOwnerDecision({candidate,recipientEmail:email,digest:"f".repeat(64),confirm}),/SECRETARIAT_CANDIDATE_UNAVAILABLE/);
  const labels:string[]=[],inputs:Array<Record<string,unknown>>=[];
  const visit=(node:unknown):void=>{
    if(typeof node==="string"||typeof node==="number"){labels.push(String(node));return;}
    if(Array.isArray(node)){node.forEach(visit);return;}
    if(!isValidElement(node))return;
    const props=node.props as Record<string,unknown>;
    if(node.type==="input")inputs.push(props);
    visit(props.children);
  };
  visit(tree);const visible=labels.join(" ");
  for(const text of [email,candidate.organizerName,candidate.eventTitle,"Europe/Vienna","interner Test","Test bestätigen"])
    assert.ok(visible.includes(text));
  assert.ok(inputs.some(input=>input.name==="confirmTest"&&input.type==="checkbox"&&input.required===true));
  assert.ok(inputs.some(input=>input.name==="candidate"));assert.ok(inputs.some(input=>input.name==="digest"));
  assert.equal(visible.split(email).length-1,1);
});
