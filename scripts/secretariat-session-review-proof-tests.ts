import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { verifySecretariatSessionReviewProof } from "../src/lib/booking/secretariat-session-review-proof";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const keys=generateKeyPairSync("ed25519"),booking=generateKeyPairSync("ed25519");
const publicKey=keys.publicKey.export({format:"der",type:"spki"}).toString("base64url");
const bookingKeyDigest=createHash("sha256").update(booking.publicKey.export({format:"der",type:"spki"})).digest("hex");
const request={action:"session_review",body:{reviewGrantId:id(1),operationId:id(2),sessionId:id(3)}};
const decisionHash="a".repeat(64),nowSeconds=1000;
function signed(payload:unknown,domain="crm-secretariat-session-review-v1") {
  const proof=Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature=sign(null,Buffer.from(`${domain}.${id(1)}.${proof}`),keys.privateKey).toString("base64url");
  return {proof,signature};
}
const payload={nonce:id(4),issuedAt:nowSeconds,expiresAt:nowSeconds+60,decisionHash,requestHash:crmPayloadDigest(request)};
const context={reviewGrantId:id(1),publicKey,bookingKeyDigest,decisionHash,request,nowSeconds};

test("review proof binds the actual immutable request to a separate key and domain",()=>{
  const result=verifySecretariatSessionReviewProof({...context,...signed(payload)});
  assert.ok(result);assert.equal(result.nonce,id(4));assert.deepEqual(result.request,request);
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.request));assert.ok(Object.isFrozen(result.request.body));
  const changed={...request,body:{...request.body,sessionId:id(5)}};
  assert.equal(verifySecretariatSessionReviewProof({...context,request:changed,...signed(payload)}),null);
  assert.equal(verifySecretariatSessionReviewProof({...context,reviewGrantId:id(5),...signed(payload)}),null);
  assert.equal(verifySecretariatSessionReviewProof({...context,decisionHash:"b".repeat(64),...signed(payload)}),null);
  assert.equal(verifySecretariatSessionReviewProof({...context,...signed(payload,"crm-secretariat-booking-test-decision-v2")}),null);
  const sameKeyDigest=createHash("sha256").update(Buffer.from(publicKey,"base64url")).digest("hex");
  assert.equal(verifySecretariatSessionReviewProof({...context,bookingKeyDigest:sameKeyDigest,...signed(payload)}),null);
  changed.body.sessionId=id(6);assert.equal(result.request.body.sessionId,id(3));
});

test("review proof rejects expired, malformed and extra authority claims",()=>{
  for(const altered of [{...payload,expiresAt:nowSeconds},{...payload,issuedAt:nowSeconds+31},
    {...payload,expiresAt:nowSeconds+301},{...payload,nonce:id(5).toUpperCase()+"x"},
    {...payload,requestHash:"b".repeat(64)},{...payload,tokenLost:true}])
    assert.equal(verifySecretariatSessionReviewProof({...context,...signed(altered)}),null);
  assert.equal(verifySecretariatSessionReviewProof({...context,request:{...request,body:{...request.body,token:"synthetic"}},...signed(payload)}),null);
  assert.equal(verifySecretariatSessionReviewProof({...context,...signed(payload),signature:"!"}),null);
});
