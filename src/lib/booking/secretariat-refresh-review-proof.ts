import "server-only";
import {createPublicKey,verify} from "node:crypto";
import {crmPayloadDigest} from "@/lib/crm-command";
import {snapshotSecretariatRefreshReview} from "./secretariat-refresh-review-contract";

const domain="crm-secretariat-refresh-review-v1";
const id=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const b64=/^[A-Za-z0-9_-]+$/;
/** Parse untrusted expiry only to restrict the subsequent DB key lock. It is
 * not authority until the entire proof has been verified with the locked key. */
export function refreshReviewProofExpiry(proof:string,nowSeconds:number):number|null {
  try {
    if(typeof proof!=="string"||proof.length>1024||!b64.test(proof)||!Number.isSafeInteger(nowSeconds))return null;
    const bytes=Buffer.from(proof,"base64url");if(bytes.toString("base64url")!==proof)return null;
    const v:unknown=JSON.parse(bytes.toString("utf8"));
    if(!v||typeof v!=="object"||Array.isArray(v))return null;
    const p=v as Record<string,unknown>;
    if(Object.keys(p).sort().join(",")!=="expiresAt,issuedAt,nonce,requestHash"||
      typeof p.nonce!=="string"||!id.test(p.nonce)||typeof p.requestHash!=="string"||!/^[a-f0-9]{64}$/.test(p.requestHash)||
      !Number.isSafeInteger(p.issuedAt)||!Number.isSafeInteger(p.expiresAt)||Number(p.issuedAt)>nowSeconds+30||
      Number(p.expiresAt)<=nowSeconds||Number(p.expiresAt)<=Number(p.issuedAt)||Number(p.expiresAt)-Number(p.issuedAt)>300||
      Number(p.expiresAt)>nowSeconds+300)return null;
    return Number(p.expiresAt);
  } catch{return null;}
}
/** Only cryptographic verification. Locked grant/key, OIDC, atomic nonce use
 * and host credential isolation are separate mandatory requirements. */
export function verifySecretariatRefreshReviewProof(input:{publicKey:string;proof:string;signature:string;request:unknown;nowSeconds:number}) {
  try {
    const expiry=refreshReviewProofExpiry(input.proof,input.nowSeconds),request=snapshotSecretariatRefreshReview(input.request);
    if(expiry===null||typeof input.publicKey!=="string"||input.publicKey.length!==59||!b64.test(input.publicKey)||
      typeof input.signature!=="string"||input.signature.length!==86||!b64.test(input.signature))return null;
    const keyBytes=Buffer.from(input.publicKey,"base64url"),signature=Buffer.from(input.signature,"base64url");
    if(keyBytes.toString("base64url")!==input.publicKey||signature.toString("base64url")!==input.signature)return null;
    const key=createPublicKey({key:keyBytes,type:"spki",format:"der"});
    if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(`${domain}.${request.body.reviewGrantId}.${input.proof}`),key,signature))return null;
    const p=JSON.parse(Buffer.from(input.proof,"base64url").toString("utf8"));
    if(p.requestHash!==crmPayloadDigest(request))return null;
    return Object.freeze({request,nonce:p.nonce as string,expiresAt:expiry});
  } catch{return null;}
}
