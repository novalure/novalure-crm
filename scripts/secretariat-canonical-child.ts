import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

async function main(){
let input="";for await(const chunk of process.stdin)input+=chunk;
const fixture=JSON.parse(input) as {session:unknown;decision:unknown;payload:unknown};
const side=process.argv[2];
const hash=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
let sessionBytes:Buffer,decisionBytes:Buffer,payloadHash:string;
if(side==="crm"){
  const session=await import("../src/lib/booking/secretariat-session-contract");
  const decision=await import("../src/lib/booking/secretariat-decision-contract");
  const payload=await import("../src/lib/booking/secretariat-booking-payload");
  const {crmPayloadDigest}=await import("../src/lib/crm-command");
  sessionBytes=session.secretariatSessionRequestBytes(fixture.session);
  decisionBytes=decision.secretariatTestDecisionBytes(fixture.decision);
  payloadHash=crmPayloadDigest(payload.snapshotSecretariatBookingDispatch(fixture.payload));
}else if(side==="evelyn"){
  const root=process.env.SECRETARIAT_EVELYN_REFERENCE_ROOT;if(!root)throw new Error("REFERENCE_ROOT_REQUIRED");
  const salesRuntime=await import(pathToFileURL(join(root,"src/business-pipelines/website-sales-runtime.ts")).href);
  const pilot=process.env.SECRETARIAT_EVELYN_PILOT_ROOT;if(!pilot)throw new Error("PILOT_ROOT_REQUIRED");
  const sender=await import(pathToFileURL(join(pilot,"src/production/secretariat-session-attempt.ts")).href);
  const crm=await import("../src/lib/booking/secretariat-session-contract");
  const review=await import("../src/lib/booking/secretariat-session-review-contract");
  const binding={tenantId:"00000000-0000-4000-8000-000000000001",
    projectId:"00000000-0000-4000-8000-000000000002",effectId:"00000000-0000-4000-8000-000000000003",
    grantId:"00000000-0000-4000-8000-000000000004",decisionHash:"a".repeat(64)};
  const attempt=new sender.SecretariatSessionAttempt(binding);
  try {
    const token=attempt.tokenForAuthenticatedSender();
    assert.equal(hash(token),attempt.issue.body.tokenHash);
    assert.deepEqual(crm.secretariatSessionRequestBytes(attempt.issue),Buffer.from(salesRuntime.canonicalWebsiteSalesRequest(attempt.issue),"utf8"));
    assert.deepEqual(crm.secretariatSessionRequestBytes(attempt.status),Buffer.from(salesRuntime.canonicalWebsiteSalesRequest(attempt.status),"utf8"));
    const recovery=sender.secretariatSessionReviewRequest(binding,"00000000-0000-4000-8000-000000000005");
    assert.deepEqual(review.secretariatSessionReviewBytes(recovery),Buffer.from(salesRuntime.canonicalWebsiteSalesRequest(recovery),"utf8"));
    assert.equal(JSON.stringify(attempt).includes(token),false);
  } finally {attempt.dispose();}
  sessionBytes=Buffer.from(salesRuntime.canonicalWebsiteSalesRequest(fixture.session),"utf8");
  decisionBytes=Buffer.from(salesRuntime.canonicalWebsiteSalesRequest(fixture.decision),"utf8");
  payloadHash=salesRuntime.websiteSalesRequestDigest(fixture.payload);
}else throw new Error("INVALID_SIDE");
// Diagnostic simulation only: explicit ICU collators are not a claim about
// any deployed runtime's default locale.
const simulations=["de-AT","en-US","tr-TR"].map(requested=>{
  const collator=new Intl.Collator(requested);
  const canonical=(value:unknown):string=>{
    if(value===null||typeof value!=="object")return JSON.stringify(value);
    if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`;
    const record=value as Record<string,unknown>;
    return `{${Object.keys(record).sort(collator.compare).map(key=>`${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  };
  return {requested,resolved:collator.resolvedOptions().locale,sessionHash:hash(canonical(fixture.session)),
    decisionHash:hash(canonical(fixture.decision)),payloadHash:hash(canonical(fixture.payload))};
});
process.stdout.write(JSON.stringify({version:process.version,locale:Intl.DateTimeFormat().resolvedOptions().locale,
  sessionBytes:sessionBytes.toString("hex"),sessionHash:hash(sessionBytes),decisionBytes:decisionBytes.toString("hex"),
  decisionHash:hash(decisionBytes),payloadHash,simulations}));
}
main().catch(error=>{process.stderr.write(`CANONICAL_CHILD_FAILED:${error instanceof Error?error.name:"UNKNOWN"}\n`);process.exitCode=1;});
