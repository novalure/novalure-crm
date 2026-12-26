import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";

const id=z.uuid().refine(value=>value===value.toLowerCase());
const schema=z.strictObject({action:z.literal("refresh_review"),body:z.strictObject({
  reviewGrantId:id,connectionId:id,refreshAttemptId:id,
})});
export type SecretariatRefreshReviewRequest=Readonly<{action:"refresh_review";body:Readonly<{
  reviewGrantId:string;connectionId:string;refreshAttemptId:string;
}>}>;

/** Neutral internal review request only. References establish neither an
 * actual attempt nor an unknown outcome, token loss, or task authority. A
 * separate purpose-bound grant and DB-locked source/attempt are required. */
export function snapshotSecretariatRefreshReview(raw:unknown):SecretariatRefreshReviewRequest {
  const parsed=schema.safeParse(raw);
  if(!parsed.success)throw new Error("SECRETARIAT_REFRESH_REVIEW_INVALID");
  return Object.freeze({action:parsed.data.action,body:Object.freeze(parsed.data.body)});
}

/** Stable non-secret references for a future, independently authorized RPC. */
export function secretariatRefreshReviewBytes(raw:unknown):Buffer {
  const value=snapshotSecretariatRefreshReview(raw);
  const bytes=Buffer.from(JSON.stringify({action:value.action,body:{connectionId:value.body.connectionId,
    refreshAttemptId:value.body.refreshAttemptId,reviewGrantId:value.body.reviewGrantId}}),"utf8");
  if(createHash("sha256").update(bytes).digest("hex")!==crmPayloadDigest(value))
    throw new Error("SECRETARIAT_REFRESH_REVIEW_CANONICALIZATION_INVALID");
  return bytes;
}
