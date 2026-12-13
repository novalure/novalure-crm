import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";
import { digestSecretariatTestDecision, parseSecretariatTestDecision } from "./secretariat-decision-contract";
import { verifySecretariatDecisionProof } from "./secretariat-decision-proof";

const id=z.uuid().refine(value=>value===value.toLowerCase());
const schema=z.strictObject({action:z.enum(["session","session_status"]),body:z.strictObject({
  operationId:id,sessionId:id,tokenHash:z.string().regex(/^[a-f0-9]{64}$/),
})});
export type SecretariatSessionRequest=Readonly<{action:"session"|"session_status";body:Readonly<{operationId:string;sessionId:string;tokenHash:string}>}>;

/** A signed session attempt or its separately signed status lookup. The
 * references are not proof that a session was committed. The trusted sender
 * must generate the opaque token itself and retain its raw value privately. */
export function snapshotSecretariatSessionRequest(raw:unknown):SecretariatSessionRequest {
  const parsed=schema.safeParse(raw);
  if(!parsed.success)throw new Error("SECRETARIAT_SESSION_INVALID");
  return Object.freeze({action:parsed.data.action,body:Object.freeze(parsed.data.body)});
}

/** Exact UTF-8 bytes for the staged SQL verifier; never include a raw token. */
export function secretariatSessionRequestBytes(raw:unknown):Buffer {
  const request=snapshotSecretariatSessionRequest(raw);
  const body=Object.fromEntries(Object.entries(request.body).sort(([a],[b])=>a.localeCompare(b)));
  const canonical=Object.fromEntries(Object.entries({action:request.action,body}).sort(([a],[b])=>a.localeCompare(b)));
  const bytes=Buffer.from(JSON.stringify(canonical),"utf8");
  if(createHash("sha256").update(bytes).digest("hex")!==crmPayloadDigest(request))throw new Error("SECRETARIAT_SESSION_CANONICALIZATION_INVALID");
  return bytes;
}

/** Cryptographic consistency only. The caller must lock the registered key,
 * authenticate the workload, and consume the nonce in the actual transaction.
 * This function neither creates a session nor grants booking authority. */
export function verifySecretariatSessionRequest(input:{candidate:unknown;request:unknown;publicKey:string;proof:string;signature:string;nowSeconds:number}):Readonly<{
  nonce:string;expiresAt:number;request:SecretariatSessionRequest;
}>|null {
  try {
    const candidate=parseSecretariatTestDecision(input.candidate),request=snapshotSecretariatSessionRequest(input.request);
    if(typeof input.publicKey!=="string"||!/^[A-Za-z0-9_-]{59}$/.test(input.publicKey))return null;
    const key=Buffer.from(input.publicKey,"base64url");
    if(key.toString("base64url")!==input.publicKey||createHash("sha256").update(key).digest("hex")!==candidate.delegationKeyDigest)return null;
    const verified=verifySecretariatDecisionProof({grantId:candidate.grantId,decisionHash:digestSecretariatTestDecision(candidate),
      requestHash:crmPayloadDigest(request),publicKey:input.publicKey,proof:input.proof,signature:input.signature,nowSeconds:input.nowSeconds});
    return verified?Object.freeze({...verified,request}):null;
  } catch{return null;}
}
