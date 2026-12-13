import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import test from "node:test";
import {crmPayloadDigest} from "../src/lib/crm-command";
import {secretariatRefreshStartBytes,snapshotSecretariatRefreshStart} from "../src/lib/booking/secretariat-refresh-start-contract";
import {refreshStartProofExpiry,verifySecretariatRefreshStartProof} from "../src/lib/booking/secretariat-refresh-start-proof";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const start={action:"refresh_start",body:{startGrantId:id(1),connectionId:id(2),refreshAttemptId:id(3),connectionRevision:4}};
const pair=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519");
const publicKey=pair.publicKey.export({format:"der",type:"spki"}).toString("base64url"),now=100000;
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString("base64url");
function signed(request:unknown=start,domain="crm-secretariat-refresh-start-v1") {
  const proof=encode({nonce:id(4),issuedAt:now,expiresAt:now+60,requestHash:crmPayloadDigest(request)});
  return {proof,signature:sign(null,Buffer.from(`${domain}.${start.body.startGrantId}.${proof}`),pair.privateKey).toString("base64url")};
}
test("immutable start snapshot binds exact grant, connection, attempt and revision",()=>{
  const raw={...start,body:{...start.body}},snapshot=snapshotSecretariatRefreshStart(raw),bytes=secretariatRefreshStartBytes(snapshot);
  raw.body.connectionId=id(9);assert.equal(snapshot.body.connectionId,id(2));assert.ok(Object.isFrozen(snapshot.body));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),crmPayloadDigest(snapshot));
  for(const [field,value] of [["startGrantId",id(9)],["connectionId",id(9)],["refreshAttemptId",id(9)],["connectionRevision",5]] as const)
    assert.notEqual(secretariatRefreshStartBytes({...start,body:{...start.body,[field]:value}}).toString(),bytes.toString());
  for(const bad of [{...start,action:"refresh_review"},{...start,body:{...start.body,connectionRevision:0}},
    {...start,body:{...start.body,connectionRevision:1.5}},{...start,body:{...start.body,unexpected:true}}])
    assert.throws(()=>snapshotSecretariatRefreshStart(bad));
});
test("start proof accepts only the distinct key, domain, exact snapshot and unexpired proof",()=>{
  const signedStart=signed(),input={...signedStart,publicKey,request:start,nowSeconds:now};
  assert.equal(verifySecretariatRefreshStartProof(input)?.nonce,id(4));
  assert.equal(refreshStartProofExpiry(signedStart.proof,now),now+60);
  for(const bad of [{...input,request:{...start,body:{...start.body,connectionRevision:5}}},
    {...input,publicKey:other.publicKey.export({format:"der" as const,type:"spki" as const}).toString("base64url")},
    {...input,...signed(start,"crm-secretariat-refresh-review-v1")},{...input,nowSeconds:now+60},
    {...input,signature:"invalid"}])assert.equal(verifySecretariatRefreshStartProof(bad),null);
});
