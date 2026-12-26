import "server-only";
import { createPublicKey, verify } from "node:crypto";

// Cryptographic primitive only. The caller must load the public key from a
// locked, purpose-specific grant, authenticate the workload, compute the hash
// from the actual decision, and atomically consume the nonce. This function
// neither performs those steps nor grants permission to book.
const domain = "crm-secretariat-booking-test-decision-v2";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const base64url = /^[A-Za-z0-9_-]+$/;

export function verifySecretariatDecisionProof(input: {
  grantId: string; publicKey: string; proof: string; signature: string;
  decisionHash: string; requestHash: string; nowSeconds: number;
}): { nonce: string; expiresAt: number } | null {
  try {
    const { grantId, publicKey, proof, signature, decisionHash, requestHash, nowSeconds } = input;
    if (!uuid.test(grantId) || !hash.test(decisionHash) || !hash.test(requestHash) || !Number.isSafeInteger(nowSeconds) ||
        publicKey.length !== 59 || !base64url.test(publicKey) || proof.length > 1024 || !base64url.test(proof) ||
        signature.length !== 86 || !base64url.test(signature)) return null;
    const publicBytes = Buffer.from(publicKey, "base64url");
    const proofBytes = Buffer.from(proof, "base64url");
    const signatureBytes = Buffer.from(signature, "base64url");
    if (publicBytes.toString("base64url") !== publicKey || proofBytes.toString("base64url") !== proof ||
        signatureBytes.toString("base64url") !== signature) return null;
    const key = createPublicKey({ key: publicBytes, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" ||
        !verify(null, Buffer.from(`${domain}.${grantId}.${proof}`), key, signatureBytes)) return null;
    const raw: unknown = JSON.parse(proofBytes.toString("utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const p = raw as Record<string, unknown>;
    if (Object.keys(p).length !== 5 || !["nonce", "issuedAt", "expiresAt", "decisionHash", "requestHash"].every(k => Object.hasOwn(p, k)) ||
        typeof p.nonce !== "string" || !uuid.test(p.nonce) || p.decisionHash !== decisionHash || p.requestHash !== requestHash ||
        !Number.isSafeInteger(p.issuedAt) || !Number.isSafeInteger(p.expiresAt) ||
        Number(p.issuedAt) > nowSeconds + 30 || Number(p.expiresAt) <= nowSeconds ||
        Number(p.expiresAt) <= Number(p.issuedAt) || Number(p.expiresAt) - Number(p.issuedAt) > 300) return null;
    return { nonce: p.nonce, expiresAt: Number(p.expiresAt) };
  } catch {
    return null;
  }
}
