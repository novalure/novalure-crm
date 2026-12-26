import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { secretariatRefreshReviewBytes,snapshotSecretariatRefreshReview } from "../src/lib/booking/secretariat-refresh-review-contract";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const request={action:"refresh_review",body:{reviewGrantId:id(1),connectionId:id(2),refreshAttemptId:id(3)}};
test("refresh review binds frozen references with no token or outcome claim",()=>{
  const snapshot=snapshotSecretariatRefreshReview(request),bytes=secretariatRefreshReviewBytes(snapshot);
  assert.ok(Object.isFrozen(snapshot)&&Object.isFrozen(snapshot.body));
  assert.equal(bytes.toString("utf8"),`{"action":"refresh_review","body":{"connectionId":"${id(2)}","refreshAttemptId":"${id(3)}","reviewGrantId":"${id(1)}"}}`);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),crmPayloadDigest(snapshot));
  for(const field of ["reviewGrantId","connectionId","refreshAttemptId"] as const)
    assert.notEqual(secretariatRefreshReviewBytes({...request,body:{...request.body,[field]:id(9)}}).toString("utf8"),bytes.toString("utf8"));
  assert.doesNotMatch(bytes.toString("utf8"),/token|unknown|lost|address/i);
});
test("refresh review rejects malformed or extra claims",()=>{
  for(const bad of [{...request,action:"hold"},{...request,body:{...request.body,refreshAttemptId:"invalid"}},
    {...request,body:{...request.body,token:"synthetic"}},{...request,body:{...request.body,outcome:"unknown"}},
    {...request,unexpected:true}])assert.throws(()=>snapshotSecretariatRefreshReview(bad),/SECRETARIAT_REFRESH_REVIEW_INVALID/);
});
