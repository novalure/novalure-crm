import "server-only";
import {createPublicKey,verify} from "node:crypto";
import {crmPayloadDigest} from "@/lib/crm-command";
import {snapshotSecretariatRefreshStart} from "./secretariat-refresh-start-contract";

const domain="crm-secretariat-refresh-start-v1";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const b64=/^[A-Za-z0-9_-]+$/;

/** The untrusted expiry may only bound a key lookup; it is not authority. */
export function refreshStartProofExpiry(proof:string,nowSeconds:number):number|null {
  try {
    if(typeof proof!=="string"||proof.length>1024||!b64.test(proof)||!Number.isSafeInteger(nowSeconds))return null;
    const bytes=Buffer.from(proof,"base64url");if(bytes.toString("base64url")!==proof)return null;
    const raw:unknown=JSON.parse(bytes.toString("utf8"));
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
    const p=raw as Record<string,unknown>;
    if(Object.keys(p).sort().join(",")!=="expiresAt,issuedAt,nonce,requestHash"||
      typeof p.nonce!=="string"||!uuid.test(p.nonce)||typeof p.requestHash!=="string"||!/^[a-f0-9]{64}$/.test(p.requestHash)||
      !Number.isSafeInteger(p.issuedAt)||!Number.isSafeInteger(p.expiresAt)||Number(p.issuedAt)>nowSeconds+30||
      Number(p.expiresAt)<=nowSeconds||Number(p.expiresAt)<=Number(p.issuedAt)||Number(p.expiresAt)-Number(p.issuedAt)>300||
      Number(p.expiresAt)>nowSeconds+300)return null;
    return Number(p.expiresAt);
  } catch{return null;}
}

/** Cryptography alone: the caller must use an authenticated principal and a
 * purpose-specific key locked from the real grant, consume nonce atomically,
 * and confirm a PENDING commit before any separate provider operation. */
export function verifySecretariatRefreshStartProof(input:{publicKey:string;proof:string;signature:string;request:unknown;nowSeconds:number}) {
  try {
    const expiresAt=refreshStartProofExpiry(input.proof,input.nowSeconds),request=snapshotSecretariatRefreshStart(input.request);
    if(expiresAt===null||typeof input.publicKey!=="string"||input.publicKey.length!==59||!b64.test(input.publicKey)||
      typeof input.signature!=="string"||input.signature.length!==86||!b64.test(input.signature))return null;
    const keyBytes=Buffer.from(input.publicKey,"base64url"),signature=Buffer.from(input.signature,"base64url");
    if(keyBytes.toString("base64url")!==input.publicKey||signature.toString("base64url")!==input.signature)return null;
    const key=createPublicKey({key:keyBytes,type:"spki",format:"der"});
    if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(`${domain}.${request.body.startGrantId}.${input.proof}`),key,signature))return null;
    const proof=JSON.parse(Buffer.from(input.proof,"base64url").toString("utf8"));
    if(proof.requestHash!==crmPayloadDigest(request))return null;
    return Object.freeze({request,nonce:proof.nonce as string,expiresAt});
  } catch{return null;}
}
