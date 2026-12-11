import assert from "node:assert/strict";
import test from "node:test";
import {GET,POST} from "../src/app/api/internal/secretariat-owner-decision/route";
import {parseSecretariatOwnerRequest} from "../src/lib/booking/secretariat-owner-request";

test("the prepared owner endpoint is closed and uncached by default",async()=>{
  for(const [handler,request] of [
    [GET,new Request("https://example.invalid/api/internal/secretariat-owner-decision?grantId=synthetic")],
    [POST,new Request("https://example.invalid/api/internal/secretariat-owner-decision",{method:"POST",body:"{}"})],
  ] as const){
    const response=await handler(request);
    assert.equal(response.status,404);assert.match(response.headers.get("cache-control")??"",/no-store/);
    assert.equal(response.headers.get("x-content-type-options"),"nosniff");assert.equal(response.headers.get("vary"),"Cookie");
    assert.deepEqual(await response.json(),{error:"Not found"});
  }
});

test("owner request rejects duplicate properties at every depth",()=>{
  const valid=JSON.stringify({candidate:{testConsent:true},confirmTest:true});
  assert.deepEqual(parseSecretariatOwnerRequest(valid),{candidate:{testConsent:true},confirmTest:true});
  for(const raw of ['{"confirmTest":true,"confirmTest":false}',
    '{"candidate":{"testConsent":true,"testConsent":false},"confirmTest":true}',
    '{ "confirmTest":true }','{"\\u0061":1}'])
    assert.throws(()=>parseSecretariatOwnerRequest(raw),/SECRETARIAT_OWNER_REQUEST_INVALID/);
});
