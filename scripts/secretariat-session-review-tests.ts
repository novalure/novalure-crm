import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { secretariatSessionReviewBytes, snapshotSecretariatSessionReview } from "../src/lib/booking/secretariat-session-review-contract";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const request={action:"session_review",body:{reviewGrantId:id(1),operationId:id(2),sessionId:id(3)}};

test("review snapshot binds the dedicated grant and existing session references",()=>{
  const raw={...request,body:{...request.body}},snapshot=snapshotSecretariatSessionReview(raw);
  assert.ok(Object.isFrozen(snapshot));assert.ok(Object.isFrozen(snapshot.body));
  assert.equal(createHash("sha256").update(secretariatSessionReviewBytes(snapshot)).digest("hex"),crmPayloadDigest(snapshot));
  raw.body.sessionId=id(4);assert.equal(snapshot.body.sessionId,id(3));
  for(const change of [{reviewGrantId:id(4)},{operationId:id(4)},{sessionId:id(4)}])
    assert.notEqual(crmPayloadDigest(snapshotSecretariatSessionReview({...request,body:{...request.body,...change}})),crmPayloadDigest(snapshot));
});

test("review accepts no raw token, token-loss assertion, title, recipient or alternate action",()=>{
  for(const change of [{token:"fake"},{tokenHash:"a".repeat(64)},{tokenLost:true},{title:"fake"},{recipient:id(4)}])
    assert.throws(()=>snapshotSecretariatSessionReview({...request,body:{...request.body,...change}}),/SECRETARIAT_SESSION_REVIEW_INVALID/);
  assert.throws(()=>snapshotSecretariatSessionReview({...request,action:"session"}),/SECRETARIAT_SESSION_REVIEW_INVALID/);
});
