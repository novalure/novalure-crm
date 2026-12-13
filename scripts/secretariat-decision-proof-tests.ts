import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { verifySecretariatDecisionProof } from "../src/lib/booking/secretariat-decision-proof";

const keys = generateKeyPairSync("ed25519");
const grantId = "00000000-0000-4000-8000-000000000001";
const nonce = "00000000-0000-4000-8000-000000000002";
const decisionHash = "a".repeat(64);
const requestHash = "c".repeat(64);
const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
function make(overrides: Record<string, unknown> = {}, domain = "crm-secretariat-booking-test-decision-v2") {
  const proof = Buffer.from(JSON.stringify({ nonce, issuedAt: 1000, expiresAt: 1100, decisionHash, requestHash, ...overrides })).toString("base64url");
  const signature = sign(null, Buffer.from(`${domain}.${grantId}.${proof}`), keys.privateKey).toString("base64url");
  return { grantId, publicKey, proof, signature, decisionHash, requestHash, nowSeconds: 1005 };
}
test("verifies a purpose-bound synthetic signature", () => {
  assert.deepEqual(verifySecretariatDecisionProof(make()), { nonce, expiresAt: 1100 });
});
test("rejects other purpose, key, grant, decision, and malformed encoding", () => {
  const other = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  for (const proof of [make({}, "website-sales-machine-v1"), { ...make(), publicKey: other },
    { ...make(), grantId: nonce }, { ...make(), decisionHash: "b".repeat(64) }, { ...make(), requestHash: "d".repeat(64) },
    { ...make(), proof: `${make().proof}=` }, make({ unexpected: true })]) {
    assert.equal(verifySecretariatDecisionProof(proof), null);
  }
});
test("rejects expired, excessive, future, or invalid nonce proofs", () => {
  for (const proof of [make({ expiresAt: 1005 }), make({ expiresAt: 1301 }),
    make({ issuedAt: 1036 }), make({ nonce: "not-a-uuid" })]) {
    assert.equal(verifySecretariatDecisionProof(proof), null);
  }
});
