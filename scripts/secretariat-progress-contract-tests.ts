import assert from "node:assert/strict";
import test from "node:test";
import {assertSecretariatProgressTransition,digestSecretariatCaseProgress,parseSecretariatCaseProgress} from "../src/lib/booking/secretariat-progress-contract";
import {inspectSecretariatProgressBase,matchesSecretariatProgressBase} from "../src/lib/booking/secretariat-progress-base";
import type {AppSession} from "../src/lib/auth/session";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const hash=(c:string)=>c.repeat(64);
const initial=()=>({contractVersion:"crm-secretariat-case-progress-v2",workspaceId:id(1),projectId:id(2),
  original:{operationId:id(3),revision:1,payloadHash:hash("a"),leadId:id(4),submissionId:id(5),acceptedAt:"2035-01-01T10:00:00.000Z"},
  followupReceiptId:id(6),followupCommandDigest:hash("b"),expectedLeadVersion:2,progressVersion:1,previousProgressDigest:null,
  qualification:{evidenceId:id(7),evidenceVersion:1,evidenceDigest:hash("c")},
  selection:{evidenceId:id(8),evidenceVersion:1,evidenceDigest:hash("d"),selectedStart:"2035-01-02T10:00:00.000Z",
    selectedEnd:"2035-01-02T10:30:00.000Z",timeZone:"Europe/Vienna",organizerId:id(9),targetContactId:id(10),recipientDigest:hash("e"),
    provider:"microsoft",connectionId:id(11),connectionRevision:2,calendarId:"fixture-write-calendar"}});
const next=(before=initial())=>({...structuredClone(before),expectedLeadVersion:3,progressVersion:2,previousProgressDigest:digestSecretariatCaseProgress(before)});

test("a revised selection stays on the confirmed Microsoft connection and calendar",()=>{
  const first=initial(),second=next(first);
  for(const changed of [{provider:"google"},{connectionId:id(12)},{connectionRevision:3},{calendarId:"other"}]){
    const selection={...second.selection,evidenceId:id(13),evidenceVersion:2,...changed};
    assert.throws(()=>assertSecretariatProgressTransition(first,{...second,selection}));
  }
});

test("an amendment snapshots and chains exact source, receipt, lead and evidence references",()=>{
  const first=initial(),frozen=parseSecretariatCaseProgress(first),second=next(first);
  assert.ok(Object.isFrozen(frozen)&&Object.isFrozen(frozen.original)&&Object.isFrozen(frozen.selection));
  assertSecretariatProgressTransition(frozen,second);
  first.original.leadId=id(20);assert.equal(frozen.original.leadId,id(4));
  assert.equal(digestSecretariatCaseProgress(frozen),digestSecretariatCaseProgress(JSON.parse(JSON.stringify(frozen))));
});

test("rejects malformed or incomplete claimed selection without claiming an issuer",()=>{
  const candidate=initial();
  assert.throws(()=>parseSecretariatCaseProgress({...candidate,selection:{...candidate.selection,selectedEnd:candidate.selection.selectedStart}}));
  assert.throws(()=>parseSecretariatCaseProgress({...candidate,selection:{...candidate.selection,timeZone:"not/a-zone"}}));
  assert.throws(()=>parseSecretariatCaseProgress({...candidate,selection:{...candidate.selection,evidenceId:null}}));
  assert.throws(()=>parseSecretariatCaseProgress({...candidate,previousProgressDigest:hash("a")}));
  assert.throws(()=>parseSecretariatCaseProgress({...candidate,unexpected:true}));
});

test("rejects stale predecessor, lead, project, original and receipt",()=>{
  const first=initial(),second=next(first);
  for(const changed of [
    {...second,progressVersion:3}, {...second,previousProgressDigest:hash("f")}, {...second,expectedLeadVersion:2},
    {...second,workspaceId:id(30)}, {...second,projectId:id(31)},
    {...second,original:{...second.original,operationId:id(32)}}, {...second,followupReceiptId:id(33)},
    {...second,followupCommandDigest:hash("f")},
  ]) assert.throws(()=>assertSecretariatProgressTransition(first,changed));
});

test("rejects recipient or organizer substitution and altered evidence at the same revision",()=>{
  const first=initial(),second=next(first);
  for(const changed of [
    {...second,selection:{...second.selection,organizerId:id(40)}},
    {...second,selection:{...second.selection,targetContactId:id(41)}},
    {...second,selection:{...second.selection,recipientDigest:hash("f")}},
    {...second,selection:{...second.selection,selectedStart:"2035-01-02T10:10:00.000Z"}},
    {...second,qualification:{...second.qualification,evidenceDigest:hash("f")}},
  ]) assert.throws(()=>assertSecretariatProgressTransition(first,changed));
  assert.doesNotThrow(()=>assertSecretariatProgressTransition(first,{...second,selection:{...second.selection,evidenceVersion:2,
    evidenceDigest:hash("f"),selectedStart:"2035-01-02T10:10:00.000Z"}}));
});

test("a stored receipt is matched to its project, original and current lead revision",()=>{
  const candidate=initial(),receipt={receiptId:candidate.followupReceiptId,workspaceId:candidate.workspaceId,projectId:candidate.projectId,
    original:candidate.original,commandDigest:candidate.followupCommandDigest,leadVersion:2};
  const stored={leadVersion:"2",requestHash:candidate.followupCommandDigest,response:{status:"COMMITTED",persisted:true,receipt}};
  assert.equal(matchesSecretariatProgressBase(candidate,stored),true);
  assert.equal(matchesSecretariatProgressBase(candidate,{...stored,leadVersion:"3"}),false);
  assert.equal(matchesSecretariatProgressBase(candidate,{...stored,requestHash:hash("f")}),false);
  assert.equal(matchesSecretariatProgressBase(candidate,{...stored,response:{...stored.response,persisted:false}}),false);
  assert.equal(matchesSecretariatProgressBase(candidate,{...stored,response:{...stored.response,receipt:{...receipt,projectId:id(40)}}}),false);
  assert.equal(matchesSecretariatProgressBase(candidate,{...stored,response:{...stored.response,receipt:{...receipt,original:{...candidate.original,leadId:id(41)}}}}),false);
});

test("service or unauthenticated caller cannot enter the personal CRM observation",async()=>{
  const candidate=initial(),base={authenticated:true,workspaceId:candidate.workspaceId,userId:id(1),source:"cookie",authSessionId:id(2),authIdentityId:id(3)};
  const denied=(error:unknown)=>!!error&&typeof error==="object"&&"code" in error&&error.code==="SECRETARIAT_PROGRESS_UNAVAILABLE";
  await assert.rejects(inspectSecretariatProgressBase({...base,source:"database"} as AppSession,candidate),denied);
  await assert.rejects(inspectSecretariatProgressBase({...base,authenticated:false} as AppSession,candidate),denied);
  await assert.rejects(inspectSecretariatProgressBase({...base,workspaceId:id(90)} as AppSession,candidate),denied);
});
