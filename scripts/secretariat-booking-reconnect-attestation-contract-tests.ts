import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingReconnectAttestationBytes, bookingReconnectAttestationMacInput,
  snapshotBookingReconnectAttestation } from "../src/lib/booking/secretariat-booking-reconnect-attestation-contract";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const value={action:"reconnect",keyId:id(7),workspaceId:id(1),userId:id(2),authSessionId:id(3),connectionId:id(4),expectedRevision:1,newRevision:2,
  tenantId:id(5),objectId:id(6),subject:"synthetic-subject",accountId:id(6),stateHash:"a".repeat(64),nonceHash:"b".repeat(64),
  writePayloadHash:"c".repeat(64),targetProject:"prj_synthetic",targetBranch:"br-synthetic",issuedAt:1_796_980_000,expiresAt:1_796_980_060};

test("reconnect attestation has fixed domain, deterministic bytes and immutable snapshot",()=>{
  const expected=`{"action":"reconnect","keyId":"${id(7)}","workspaceId":"${id(1)}","userId":"${id(2)}","authSessionId":"${id(3)}","connectionId":"${id(4)}",`+
    `"expectedRevision":1,"newRevision":2,"tenantId":"${id(5)}","objectId":"${id(6)}",`+
    `"subject":"synthetic-subject","accountId":"${id(6)}","stateHash":"${"a".repeat(64)}",`+
    `"nonceHash":"${"b".repeat(64)}","writePayloadHash":"${"c".repeat(64)}",`+
    `"targetProject":"prj_synthetic","targetBranch":"br-synthetic","issuedAt":1796980000,"expiresAt":1796980060}`;
  assert.equal(bookingReconnectAttestationBytes(value),expected);
  assert.equal(bookingReconnectAttestationMacInput(value),`booking-microsoft-reconnect-attestation-v1.${expected}`);
  const vector=JSON.parse(readFileSync(new URL("./fixtures/secretariat-booking-reconnect-mac-v1.json",import.meta.url),"utf8"));
  assert.equal(vector.payload,expected);
  assert.equal(createHmac("sha256",Buffer.from(vector.keyHex,"hex")).update(bookingReconnectAttestationMacInput(value),"utf8").digest("hex"),vector.macHex);
  assert.notEqual(createHmac("sha256",Buffer.from(vector.keyHex,"hex"))
    .update(bookingReconnectAttestationMacInput({...value,keyId:id(8)}),"utf8").digest("hex"),vector.macHex);
  const reversed=Object.fromEntries(Object.entries(value).reverse());
  assert.equal(bookingReconnectAttestationBytes(reversed),expected);
  assert.ok(Object.isFrozen(snapshotBookingReconnectAttestation(value)));
});

test("reconnect attestation rejects ambiguous fields, account mismatch, invalid revisions and wide deadlines",()=>{
  for(const bad of [{...value,accountId:id(7)},{...value,tenantId:"AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"},
    {...value,action:"refresh"},{...value,expectedRevision:0},{...value,newRevision:1},{...value,newRevision:3},{...value,newRevision:1.5},
    {...value,expiresAt:value.issuedAt},{...value,expiresAt:value.issuedAt+61},
    {...value,subject:"synthetic subject"},{...value,nonceHash:"A".repeat(64)},
    {...value,targetBranch:"invalid/branch"},{...value,unexpected:"value"}])
    assert.throws(()=>bookingReconnectAttestationBytes(bad));
});
