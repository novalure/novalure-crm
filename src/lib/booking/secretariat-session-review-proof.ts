import "server-only";
import { createHash, createPublicKey, verify } from "node:crypto";
import { crmPayloadDigest } from "@/lib/crm-command";
import { snapshotSecretariatSessionReview, type SecretariatSessionReviewRequest } from "./secretariat-session-review-contract";

const domain="crm-secretariat-session-review-v1";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash=/^[0-9a-f]{64}$/;
const base64url=/^[A-Za-z0-9_-]+$/;

/** Cryptographic check only: grant, decision, both keys and workload must
 * come from independently authenticated, locked records. The nonce must be
 * consumed in the same DB transaction as the independently authorized task.
 * A valid proof does not establish token loss, a session or task authority. */
export function verifySecretariatSessionReviewProof(input:{
  reviewGrantId:string;publicKey:string;bookingKeyDigest:string;decisionHash:string;
  proof:string;signature:string;request:unknown;nowSeconds:number;
}):Readonly<{request:SecretariatSessionReviewRequest;nonce:string;expiresAt:number}>|null {
  try {
    const {reviewGrantId,publicKey,bookingKeyDigest,decisionHash,proof,signature,nowSeconds}=input;
    const request=snapshotSecretariatSessionReview(input.request);
    if(!uuid.test(reviewGrantId)||request.body.reviewGrantId!==reviewGrantId||!hash.test(bookingKeyDigest)||!hash.test(decisionHash)||
      !Number.isSafeInteger(nowSeconds)||publicKey.length!==59||!base64url.test(publicKey)||
      proof.length>1024||!base64url.test(proof)||signature.length!==86||!base64url.test(signature))return null;
    const keyBytes=Buffer.from(publicKey,"base64url"),proofBytes=Buffer.from(proof,"base64url"),signatureBytes=Buffer.from(signature,"base64url");
    if(keyBytes.toString("base64url")!==publicKey||proofBytes.toString("base64url")!==proof||signatureBytes.toString("base64url")!==signature||
      createHash("sha256").update(keyBytes).digest("hex")===bookingKeyDigest)return null;
    const key=createPublicKey({key:keyBytes,format:"der",type:"spki"});
    if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(`${domain}.${reviewGrantId}.${proof}`),key,signatureBytes))return null;
    const raw:unknown=JSON.parse(proofBytes.toString("utf8"));
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
    const p=raw as Record<string,unknown>;
    if(Object.keys(p).length!==5||!["nonce","issuedAt","expiresAt","decisionHash","requestHash"].every(k=>Object.hasOwn(p,k))||
      typeof p.nonce!=="string"||!uuid.test(p.nonce)||p.decisionHash!==decisionHash||p.requestHash!==crmPayloadDigest(request)||
      !Number.isSafeInteger(p.issuedAt)||!Number.isSafeInteger(p.expiresAt)||Number(p.issuedAt)>nowSeconds+30||
      Number(p.expiresAt)<=nowSeconds||Number(p.expiresAt)<=Number(p.issuedAt)||Number(p.expiresAt)-Number(p.issuedAt)>300)return null;
    return Object.freeze({request,nonce:p.nonce,expiresAt:Number(p.expiresAt)});
  } catch {return null;}
}
