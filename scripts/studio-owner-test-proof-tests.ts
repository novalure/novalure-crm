import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import { buildStudioEnquirySignature, parseStudioEnquiryRequest, studioEnquiryHash,
  type StudioEnquirySnapshot } from "../src/lib/studio-enquiry-contract";
import { verifyStudioOwnerTestRequest, assertStudioOwnerTestContext, createStudioOwnerTestVerification,
  type StudioOwnerTestContext } from "../src/lib/studio-owner-test-proof";

const secret = "synthetic-owner-test-unit-only-signing-secret";
const email = "owner-test-unit@example.invalid";
function fixture() {
  const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(),
    confirmedAt: new Date().toISOString(), consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" },
    brief: { values: { goals: "Synthetic text-only website request", email, contactMethod: "email" },
      summary: "Synthetic text-only request", openQuestions: [] }, files: [], websites: [], syntheticTest: true };
  const payload = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "finalize", operationId: randomUUID(),
    revision: 1, payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
  const rawBody=JSON.stringify(payload), nowMs=Date.now(), timestamp=String(Math.floor(nowMs/1000));
  const ownerProof=timestamp+"."+createHmac("sha256",secret)
    .update(`novalure-studio-synthetic-test-v1.${timestamp}.${payload.operationId}.${email}`,"utf8").digest("base64url");
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_R32Okl6AHijTohvuKmryuTLjWMsk",
    VERCEL_GIT_COMMIT_SHA: "a".repeat(40), STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA: "a".repeat(40),
    STUDIO_PUBLIC_ENQUIRY_ENABLED: "1", STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID: "synthetic-unit-only",
    STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID: "prj_R32Okl6AHijTohvuKmryuTLjWMsk",
    STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN: "https://www.novalure-crm.app",
    STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID: "prj_ktiCTisS9QmWy4vkHLO8HG3BrhQp",
    STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN: "https://novalurestudio.ie",
    STUDIO_ENQUIRY_SIGNING_SECRET: secret, NOVALURE_STUDIO_SYNTHETIC_TEST_EMAIL: email };
  const request = new Request("https://www.novalure-crm.app/api/public/website-sales/enquiry", { method: "POST", body: rawBody,
    headers: { "content-type": "application/json", "idempotency-key": payload.operationId,
      "x-novalure-timestamp": timestamp, "x-novalure-signature": buildStudioEnquirySignature(rawBody,timestamp,secret),
      "x-studio-origin": "https://novalurestudio.ie", "x-studio-project-id": "prj_ktiCTisS9QmWy4vkHLO8HG3BrhQp",
      "x-studio-synthetic-test-proof": ownerProof } });
  return {payload,rawBody,nowMs,env,request};
}

test("Owner-Test capability rechecks both existing HMACs and binds the complete original request", () => {
  const input=fixture(), context=verifyStudioOwnerTestRequest(input);assert.ok(context);
  const verification=createStudioOwnerTestVerification(context,input.payload,input.nowMs);
  assert.deepEqual(Object.keys(verification).sort(),['authorityReference','checkedAtMs','ingressExpiresAtMs','proofId','verifiedAtMs']);
  assert.match(verification.proofId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(verification.authorityReference,`studio-owner-test-v1:${verification.proofId}`);
  assert.equal(verification.checkedAtMs,input.nowMs);
  assert.ok(verification.ingressExpiresAtMs<=input.nowMs+300000);
  assert.ok(verification.ingressExpiresAtMs<=Number(input.request.headers.get('x-novalure-timestamp'))*1000+300000);
  const replaceHeader=(key:string,value:string)=>{
    const headers=new Headers(input.request.headers);headers.set(key,value);
    return {...input,request:new Request(input.request.url,{method:'POST',headers,body:input.rawBody})};
  };
  for(const key of ['x-novalure-signature','x-studio-synthetic-test-proof','x-studio-origin','x-studio-project-id','idempotency-key'])
    assert.throws(()=>verifyStudioOwnerTestRequest(replaceHeader(key,'invalid')),/synthetic_test_not_authorized/);
  assert.throws(()=>verifyStudioOwnerTestRequest({...input,rawBody:input.rawBody+' '}),/synthetic_test_not_authorized/);
  assert.throws(()=>verifyStudioOwnerTestRequest({...input,payload:{...input.payload,revision:2}}),/synthetic_test_not_authorized/);
  assert.throws(()=>verifyStudioOwnerTestRequest({...input,env:{...input.env,VERCEL_PROJECT_ID:'foreign'}}),/synthetic_test_not_authorized/);
  assert.throws(()=>verifyStudioOwnerTestRequest({...input,nowMs:input.nowMs+300001}),/synthetic_test_not_authorized/);
  assert.throws(()=>createStudioOwnerTestVerification({} as StudioOwnerTestContext,input.payload),/synthetic_test_not_authorized/);
  assert.throws(()=>createStudioOwnerTestVerification(context,{...input.payload,revision:2}),/synthetic_test_not_authorized/);
  assert.throws(()=>assertStudioOwnerTestContext(context,input.payload,verification.ingressExpiresAtMs),/owner_test_proof_expired/);
  assert.throws(()=>parseStudioEnquiryRequest({...input.payload,ownerTestVerification:verification}),/invalid_enquiry/);
});

test("Ordinary intake and Preview cannot mint a production Owner-Test context",()=>{
  const input=fixture();
  assert.equal(verifyStudioOwnerTestRequest({...input,env:{...input.env,VERCEL_ENV:'preview'}}),null);
  const ordinary=structuredClone(input.payload);ordinary.snapshot.syntheticTest=false;
  ordinary.payloadHash=studioEnquiryHash(JSON.stringify(ordinary.snapshot));
  assert.equal(verifyStudioOwnerTestRequest({...input,payload:ordinary}),null);
});
