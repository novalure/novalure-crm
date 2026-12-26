import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";

const id=z.uuid().refine(value=>value===value.toLowerCase());
const schema=z.strictObject({action:z.literal("session_review"),body:z.strictObject({
  reviewGrantId:id,operationId:id,sessionId:id,
})});
export type SecretariatSessionReviewRequest=Readonly<{action:"session_review";body:Readonly<{
  reviewGrantId:string;operationId:string;sessionId:string;
}>}>;

/** A neutral internal status-review request. The references alone do not
 * prove token loss, a session, an unresolved A1 effect, or task authority. */
export function snapshotSecretariatSessionReview(raw:unknown):SecretariatSessionReviewRequest {
  const parsed=schema.safeParse(raw);
  if(!parsed.success)throw new Error("SECRETARIAT_SESSION_REVIEW_INVALID");
  return Object.freeze({action:parsed.data.action,body:Object.freeze(parsed.data.body)});
}

/** Canonical non-secret references for the later separately authorized RPC. */
export function secretariatSessionReviewBytes(raw:unknown):Buffer {
  const request=snapshotSecretariatSessionReview(raw);
  const body=Object.fromEntries(Object.entries(request.body).sort(([a],[b])=>a.localeCompare(b)));
  const canonical=Object.fromEntries(Object.entries({action:request.action,body}).sort(([a],[b])=>a.localeCompare(b)));
  const bytes=Buffer.from(JSON.stringify(canonical),"utf8");
  if(createHash("sha256").update(bytes).digest("hex")!==crmPayloadDigest(request))throw new Error("SECRETARIAT_SESSION_REVIEW_CANONICALIZATION_INVALID");
  return bytes;
}
